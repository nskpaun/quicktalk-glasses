// The prototype's conversation state machine, kept outside React so that key
// handlers, timers and network callbacks always see current state.
//
// Phases:
//   listening - waiting for the partner to say something
//   finding   - replies requested, none shown yet
//   choosing  - at least one reply is shown; swipes highlight, a pinch confirms
//   checking  - a pinch was made; input is still recorded for a short settle window,
//               then the intent guard is asked. Replies keep arriving meanwhile.
//   hold      - the guard judged the pick unintended; nothing is spoken and input
//               is ignored until it has been quiet for HOLD_CALM_MS
//   speaking  - the chosen reply is being spoken aloud

import { makeFidgetBurst } from "../fidget";
import { fallbackDecision, SETTLE_MS, WINDOW_MS } from "../guard";
import {
  SLOT_DIRECTIONS,
  type Decision,
  type GestureDirection,
  type GestureEvent,
  type GestureType,
  type GuardSource,
  type Persona,
  type Reply,
  type Turn,
} from "../types";
import { ApiError, fetchIntent, fetchReplies } from "./api";

export type Phase = "listening" | "finding" | "choosing" | "checking" | "hold" | "speaking";

export const HOLD_CALM_MS = 2500;
const MAX_HISTORY = 8;
const MAX_HEARD_CHARS = 600;
const MAX_AVOID = 12;
const PERSONA_KEY = "quicktalk.persona";

export const DEFAULT_PERSONA: Persona = {
  name: "Luke",
  about:
    "Luke is 35. He has Down syndrome and autism. He lives with his Mom and Dad. " +
    "He can get overstimulated and temporarily lose motor control.",
};

export type GuardRecord = {
  decision: Decision;
  /** "offline" means the server could not be reached and the same rule ran in the browser. */
  source: GuardSource | "offline" | null;
  /** The trace that was sent, relative to the confirming pinch (t=0). Includes the settle window after it. */
  events: GestureEvent[];
  reply: Reply;
};

export type SessionState = {
  phase: Phase;
  persona: Persona;
  history: Turn[];
  heard: string | null;
  replies: (Reply | null)[];
  /** True while more replies may still arrive. */
  streaming: boolean;
  highlighted: number | null;
  speaking: Reply | null;
  error: string | null;
  guard: GuardRecord | null;
  /** Changes every time the hold's quiet timer restarts. */
  holdTick: number;
  fidgeting: boolean;
  /** The most recent gesture, for showing input on screen. `n` counts gestures. */
  lastGesture: { n: number; type: GestureType; direction: GestureDirection | null } | null;
  /** The server answered 401; the passcode screen should be shown. */
  locked: boolean;
};

const NO_REPLIES: (Reply | null)[] = [null, null, null, null];

type TraceEntry = { at: number; type: GestureType; direction: GestureDirection | null };

export class Session {
  private state: SessionState = {
    phase: "listening",
    persona: DEFAULT_PERSONA,
    history: [],
    heard: null,
    replies: NO_REPLIES,
    streaming: false,
    highlighted: null,
    speaking: null,
    error: null,
    guard: null,
    holdTick: 0,
    fidgeting: false,
    lastGesture: null,
    locked: false,
  };

  private listeners = new Set<() => void>();
  private trace: TraceEntry[] = [];
  /** Events before this time are not sent to the guard. Reset when a hold clears. */
  private traceStart = 0;
  private offered: string[] = [];
  private repliesAbort: AbortController | null = null;
  private checkId = 0;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private speechTimer: ReturnType<typeof setTimeout> | null = null;
  private fidgetTimers: ReturnType<typeof setTimeout>[] = [];

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): SessionState => this.state;

  private set(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  // --- persona -------------------------------------------------------------

  loadPersona(): void {
    try {
      const saved = JSON.parse(localStorage.getItem(PERSONA_KEY) ?? "null") as Partial<Persona> | null;
      if (saved && typeof saved.name === "string" && typeof saved.about === "string") {
        this.set({ persona: { name: saved.name, about: saved.about } });
      }
    } catch {
      // Unreadable storage: keep the default.
    }
  }

  setPersona(persona: Persona): void {
    this.set({ persona });
    try {
      localStorage.setItem(PERSONA_KEY, JSON.stringify(persona));
    } catch {
      // Storage unavailable: the edit still applies for this visit.
    }
  }

  // --- partner -------------------------------------------------------------

  /** The partner said something. Starts a new turn and asks for replies. */
  hear(text: string): void {
    const heard = text.trim().slice(0, MAX_HEARD_CHARS);
    if (!heard) return;

    this.stopFidget();
    this.stopSpeech();
    this.clearHoldTimer();
    this.checkId++;

    // If the last thing heard never got an answer, keep it in the history as unanswered.
    const history = this.state.heard
      ? [...this.state.history, { heard: this.state.heard, said: null }].slice(-MAX_HISTORY)
      : this.state.history;

    this.offered = [];
    this.set({
      phase: "finding",
      heard,
      history,
      replies: NO_REPLIES,
      streaming: true,
      highlighted: null,
      speaking: null,
      error: null,
    });
    void this.loadReplies(heard);
  }

  private async loadReplies(heard: string): Promise<void> {
    this.repliesAbort?.abort();
    const abort = new AbortController();
    this.repliesAbort = abort;
    const persona = {
      name: this.state.persona.name.trim() || DEFAULT_PERSONA.name,
      about: this.state.persona.about,
    };

    try {
      await fetchReplies(
        { heard, persona, history: this.state.history, avoid: this.offered.length ? this.offered : undefined },
        (index, reply) => {
          if (abort.signal.aborted) return;
          const replies = [...this.state.replies];
          replies[index] = reply;
          this.set({ replies, phase: this.state.phase === "finding" ? "choosing" : this.state.phase });
        },
        abort.signal,
      );
      if (!abort.signal.aborted) this.set({ streaming: false });
    } catch (error) {
      if (abort.signal.aborted) return;
      const message = error instanceof ApiError ? error.message : "Could not reach QuickTalk. Check the connection.";
      const { phase } = this.state;
      const serverRejected = error instanceof ApiError && error.status !== 0;
      if ((phase === "checking" || phase === "hold") && !serverRejected) {
        // The connection dropped while a pick was being checked or held. The replies
        // already shown arrived whole, so the pick stands; only the rest is lost.
        this.set({ streaming: false, error: message });
        return;
      }
      // Otherwise nothing shown can be used: drop the set, and any pick made from it.
      this.checkId++;
      this.clearHoldTimer();
      this.set({
        phase: "listening",
        replies: NO_REPLIES,
        streaming: false,
        highlighted: null,
        locked: error instanceof ApiError && error.status === 401 ? true : this.state.locked,
        error: message,
      });
    }
  }

  private moreReplies(): void {
    const { phase, streaming, heard, replies } = this.state;
    if (phase !== "choosing" || streaming || !heard) return;
    const shown = replies.filter((r): r is Reply => r !== null).map((r) => r.text);
    this.offered = [...this.offered, ...shown].slice(-MAX_AVOID);
    this.set({ phase: "finding", replies: NO_REPLIES, streaming: true, highlighted: null, error: null });
    void this.loadReplies(heard);
  }

  // --- wearer input ----------------------------------------------------------

  /** Every gesture is recorded with its time, whatever the phase. */
  gesture(type: GestureType, direction: GestureDirection | null = null): void {
    const now = performance.now();
    this.trace.push({ at: now, type, direction });
    while (this.trace.length > 0 && now - this.trace[0]!.at > 2 * WINDOW_MS) this.trace.shift();
    this.set({ lastGesture: { n: (this.state.lastGesture?.n ?? 0) + 1, type, direction } });

    const state = this.state;
    switch (state.phase) {
      case "hold":
        // Input during a hold changes nothing; it only restarts the wait for quiet.
        this.startHoldTimer();
        return;
      case "speaking":
        if (type === "back") this.stopSpeech(true);
        return;
      case "finding":
      case "choosing":
        if (type === "swipe") {
          const index = SLOT_DIRECTIONS.indexOf(direction as (typeof SLOT_DIRECTIONS)[number]);
          if (index >= 0 && state.replies[index]) this.set({ highlighted: index });
        } else if (type === "back") {
          this.set({ highlighted: null });
        } else if (type === "turn") {
          this.moreReplies();
        } else if (type === "pinch" && state.highlighted !== null) {
          void this.confirm(now, state.highlighted);
        }
        return;
      default:
        return;
    }
  }

  private async confirm(pinchAt: number, highlighted: number): Promise<void> {
    const reply = this.state.replies[highlighted];
    if (!reply) return;

    // What the wearer was looking at when they pinched. Replies still on their way
    // keep arriving: if the guard holds this pick, the wearer needs the full set.
    const { replies, heard, history } = this.state;
    const id = ++this.checkId;
    this.set({ phase: "checking", error: null });

    // Keep recording for a moment before asking. Input that carries on straight
    // after the pinch means the pinch was part of a burst, and the guard has to see it.
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    if (id !== this.checkId) return;

    const from = Math.max(pinchAt - WINDOW_MS, this.traceStart);
    const events: GestureEvent[] = this.trace
      .filter((e) => e.at >= from && e.at <= pinchAt + SETTLE_MS)
      .map((e) => ({ t: Math.round(e.at - pinchAt), type: e.type, direction: e.direction }));

    let record: GuardRecord;
    try {
      const { decision, source } = await fetchIntent({ heard: heard ?? "", replies, highlighted, events, history });
      record = { decision, source, events, reply };
    } catch (error) {
      if (id !== this.checkId) return;
      if (error instanceof ApiError && (error.status === 401 || error.status === 400)) {
        this.set({ phase: "choosing", locked: error.status === 401 ? true : this.state.locked, error: error.message });
        return;
      }
      // Server unreachable or rate limited: apply the same deterministic rule here
      // rather than leave the wearer unable to say a reply they already have.
      record = { decision: fallbackDecision({ replies, highlighted, events }), source: "offline", events, reply };
    }
    if (id !== this.checkId) return;

    this.set({ guard: record });
    if (record.decision.decision === "speak") {
      // The choice is made; replies still on their way are no longer needed.
      this.repliesAbort?.abort();
      this.speak(reply);
    } else {
      this.enterHold();
    }
  }

  private enterHold(): void {
    this.set({ phase: "hold", highlighted: null });
    this.startHoldTimer();
  }

  private startHoldTimer(): void {
    this.clearHoldTimer();
    this.set({ holdTick: this.state.holdTick + 1 });
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      if (this.state.phase !== "hold") return;
      // Start the trace fresh so the burst that caused the hold is not counted
      // against the next, deliberate pick.
      this.traceStart = performance.now();
      this.set({ phase: this.state.replies.some(Boolean) ? "choosing" : "listening" });
    }, HOLD_CALM_MS);
  }

  private clearHoldTimer(): void {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  // --- speaking ------------------------------------------------------------

  private speak(reply: Reply): void {
    const heard = this.state.heard;
    const history = heard
      ? [...this.state.history, { heard, said: reply.text }].slice(-MAX_HISTORY)
      : this.state.history;
    this.set({ phase: "speaking", speaking: reply, history, heard: null, streaming: false });

    const started = performance.now();
    const finish = () => {
      // Keep the speaking state on screen long enough to read, even if speech ends at once.
      const wait = Math.max(0, 1200 - (performance.now() - started));
      if (this.speechTimer) clearTimeout(this.speechTimer);
      this.speechTimer = setTimeout(() => this.endSpeaking(), wait);
    };

    const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (synth && typeof SpeechSynthesisUtterance !== "undefined") {
      const utterance = new SpeechSynthesisUtterance(reply.text);
      utterance.onend = finish;
      utterance.onerror = finish;
      synth.cancel();
      synth.speak(utterance);
      // Some browsers never fire onend (no voices, tab muted). Do not get stuck.
      this.speechTimer = setTimeout(finish, 2500 + reply.text.length * 90);
    } else {
      this.speechTimer = setTimeout(finish, 1800);
    }
  }

  private endSpeaking(): void {
    this.speechTimer = null;
    if (this.state.phase !== "speaking") return;
    this.set({ phase: "listening", speaking: null, replies: NO_REPLIES, highlighted: null });
  }

  private stopSpeech(endPhase = false): void {
    if (this.speechTimer) clearTimeout(this.speechTimer);
    this.speechTimer = null;
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    if (endPhase) this.endSpeaking();
  }

  // --- fidget simulation -----------------------------------------------------

  /** Inject a burst of erratic gestures with pinches in it, timed like real input. */
  fidget(): void {
    const { phase, replies, fidgeting } = this.state;
    if (fidgeting || (phase !== "choosing" && phase !== "finding")) return;
    const available = replies.flatMap((reply, index) => (reply ? [index] : []));
    if (available.length === 0) return;

    this.set({ fidgeting: true });
    let at = 0;
    const steps = makeFidgetBurst(available);
    steps.forEach((step, i) => {
      at += step.delay;
      this.fidgetTimers.push(
        setTimeout(() => {
          this.gesture(step.type, step.direction);
          if (i === steps.length - 1) this.stopFidget();
        }, at),
      );
    });
  }

  private stopFidget(): void {
    for (const timer of this.fidgetTimers) clearTimeout(timer);
    this.fidgetTimers = [];
    if (this.state.fidgeting) this.set({ fidgeting: false });
  }

  // --- misc ------------------------------------------------------------------

  /** Forget the conversation and go back to waiting for the partner. */
  reset(): void {
    this.dispose();
    this.trace = [];
    this.traceStart = 0;
    this.offered = [];
    this.set({
      phase: "listening",
      history: [],
      heard: null,
      replies: NO_REPLIES,
      streaming: false,
      highlighted: null,
      speaking: null,
      error: null,
      guard: null,
    });
  }

  dismissError(): void {
    this.set({ error: null });
  }

  unlocked(): void {
    this.set({ locked: false, error: null });
  }

  dispose(): void {
    this.checkId++;
    this.repliesAbort?.abort();
    this.stopFidget();
    this.stopSpeech();
    this.clearHoldTimer();
  }
}
