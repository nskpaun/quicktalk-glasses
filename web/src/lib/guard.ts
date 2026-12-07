// Deterministic part of the intent guard. Pure functions, no I/O.
//
// It does two jobs:
//   precheck()         - answers without a model call when that is safe.
//   fallbackDecision() - answers when the model call fails.
//
// Both read the same features from the gesture trace: the six seconds before the
// confirming pinch and the fraction of a second after it. The model call in between
// (see server/claude.ts) also weighs the conversation; this module only looks at
// how the input was made, never at what the reply says.

import type { Decision, GestureEvent, Reply, SwipeDirection } from "./types";

/** How much of the trace is considered, counted back from the confirming pinch. */
export const WINDOW_MS = 6000;

/**
 * How long a client waits after the confirming pinch before asking the guard, still
 * recording. Input that carries on straight after the pinch means the pinch was part
 * of a burst, so it has to be in the trace.
 */
export const SETTLE_MS = 350;

/** Events later than this after the pinch are ignored. Wider than SETTLE_MS to allow for clock slack. */
const AFTER_MS = 600;
/** A pinch this close to t=0 is taken as the confirming pinch, so a client clock that is slightly off still matches. */
const CONFIRM_TOLERANCE_MS = 250;

const REVERSAL_WITHIN_MS = 800;
const RECENT_PINCH_MS = 1500;
const RECENT_DIRECTION_MS = 2000;

const OPPOSITE: Record<SwipeDirection, SwipeDirection> = {
  up: "down",
  down: "up",
  left: "right",
  right: "left",
};

export type TraceFeatures = {
  /** Events in the window, including the confirming pinch and anything after it. */
  total: number;
  swipes: number;
  /** Pinches in the whole window, including the confirming one. */
  pinches: number;
  /** Pinches from 1.5 s before the confirming pinch onward, including it. */
  recentPinches: number;
  /** Swipes immediately followed (within 0.8 s) by a swipe in the opposite direction. */
  reversals: number;
  /** Distinct swipe directions from 2 s before the confirming pinch onward. */
  recentDirections: number;
  /** Most events seen in any one-second span. */
  peakPerSecond: number;
  /** Smallest gap between two consecutive events, or null with fewer than two events. */
  minGapMs: number | null;
  /** Gap between the confirming pinch and the event before it, or null if nothing came before. */
  dwellMs: number | null;
  /** Events that came after the confirming pinch. */
  after: number;
};

export type TraceVerdict = "calm" | "unclear" | "erratic";

export type TraceAnalysis = {
  verdict: TraceVerdict;
  /** 0 and up. 3 or more is erratic. */
  score: number;
  features: TraceFeatures;
  /** Plain descriptions of what pushed the score up, strongest first. Empty for a calm trace. */
  signals: string[];
};

export type Trace = {
  /** Events inside the window, oldest first. */
  events: GestureEvent[];
  /** Index of the confirming pinch in `events`. */
  confirm: number;
};

/**
 * Keep the events inside the window, oldest first, and find the confirming pinch:
 * the pinch nearest t=0. Events after it stay in the trace. A pinch is added at t=0
 * only when the client sent none near it.
 */
export function normalizeTrace(raw: GestureEvent[]): Trace {
  const events = raw
    .filter((e) => Number.isFinite(e.t) && e.t >= -WINDOW_MS && e.t <= AFTER_MS)
    .sort((a, b) => a.t - b.t);

  let confirm = -1;
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    if (e.type !== "pinch" || Math.abs(e.t) > CONFIRM_TOLERANCE_MS) continue;
    if (confirm < 0 || Math.abs(e.t) < Math.abs(events[confirm]!.t)) confirm = i;
  }

  if (confirm < 0) {
    // Insert in time order: after everything at or before t=0, before anything later.
    const firstLater = events.findIndex((e) => e.t > 0);
    confirm = firstLater < 0 ? events.length : firstLater;
    events.splice(confirm, 0, { t: 0, type: "pinch", direction: null });
  }
  return { events, confirm };
}

function isSwipeDirection(d: GestureEvent["direction"]): d is SwipeDirection {
  return d === "up" || d === "down" || d === "left" || d === "right";
}

export function extractFeatures(rawEvents: GestureEvent[]): TraceFeatures {
  const { events, confirm } = normalizeTrace(rawEvents);
  const confirmT = events[confirm]!.t;

  let reversals = 0;
  let minGapMs: number | null = null;
  let peakPerSecond = 0;
  let previousSwipe: GestureEvent | null = null;
  const recentDirections = new Set<string>();

  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;

    if (i > 0) {
      const gap = e.t - events[i - 1]!.t;
      if (minGapMs === null || gap < minGapMs) minGapMs = gap;
    }

    // Events in the one-second span starting at this event.
    let inSpan = 0;
    for (let j = i; j < events.length && events[j]!.t - e.t <= 1000; j++) inSpan++;
    if (inSpan > peakPerSecond) peakPerSecond = inSpan;

    if (e.type === "swipe" && isSwipeDirection(e.direction)) {
      if (
        previousSwipe &&
        isSwipeDirection(previousSwipe.direction) &&
        OPPOSITE[previousSwipe.direction] === e.direction &&
        e.t - previousSwipe.t <= REVERSAL_WITHIN_MS
      ) {
        reversals++;
      }
      previousSwipe = e;
      if (e.t >= confirmT - RECENT_DIRECTION_MS) recentDirections.add(e.direction);
    }
  }

  const before = events[confirm - 1];
  return {
    total: events.length,
    swipes: events.filter((e) => e.type === "swipe").length,
    pinches: events.filter((e) => e.type === "pinch").length,
    recentPinches: events.filter((e) => e.type === "pinch" && e.t >= confirmT - RECENT_PINCH_MS).length,
    reversals,
    recentDirections: recentDirections.size,
    peakPerSecond,
    minGapMs,
    dwellMs: before ? confirmT - before.t : null,
    after: events.length - 1 - confirm,
  };
}

export function analyzeTrace(events: GestureEvent[]): TraceAnalysis {
  const f = extractFeatures(events);
  const found: { points: number; text: string }[] = [];
  const add = (points: number, text: string) => found.push({ points, text });

  if (f.peakPerSecond >= 6) add(2, `${f.peakPerSecond} inputs within one second`);
  else if (f.peakPerSecond >= 4) add(1, `${f.peakPerSecond} inputs within one second`);

  if (f.reversals >= 2) add(2, `${f.reversals} quick swipes back and forth`);
  else if (f.reversals === 1) add(1, "one quick swipe back and forth");

  if (f.recentPinches >= 3) add(2, `${f.recentPinches} pinches in quick succession`);
  else if (f.recentPinches === 2) add(1, "two pinches close together");

  if (f.recentDirections >= 3) add(1, `swipes in ${f.recentDirections} different directions within two seconds`);

  if (f.dwellMs !== null && f.dwellMs < 120) add(1, "the pinch came almost on top of the previous input");

  if (f.minGapMs !== null && f.minGapMs < 80) add(1, "inputs less than a tenth of a second apart");

  // Input that carries on straight after the pinch: the hand had not stopped, so the
  // pinch was probably one more movement in a burst rather than a choice. Two or more
  // is enough to call the trace erratic on its own; one may be a slip.
  if (f.after >= 2) add(3, `${f.after} more inputs straight after the pinch`);
  else if (f.after === 1) add(1, "one more input straight after the pinch");

  const score = found.reduce((total, signal) => total + signal.points, 0);
  // Strongest first, so a reason built from the first two names what mattered most.
  const signals = found.sort((a, b) => b.points - a.points).map((signal) => signal.text);

  // Calm is deliberately narrow: a few well-spaced inputs, one pinch, nothing after it,
  // nothing contradictory anywhere in the window. Anything outside it goes to the model
  // rather than being guessed here.
  const calm =
    score === 0 &&
    f.total <= 4 &&
    f.pinches === 1 &&
    f.peakPerSecond <= 3 &&
    (f.minGapMs === null || f.minGapMs >= 200);

  const verdict: TraceVerdict = calm ? "calm" : score >= 3 ? "erratic" : "unclear";
  return { verdict, score, features: f, signals };
}

export type GuardInput = {
  replies: (Reply | null)[];
  highlighted: number;
  events: GestureEvent[];
};

/**
 * Decide without the model when the answer does not depend on the conversation.
 * Returns null when the model should be asked.
 *
 * "speak" is returned only for a calm trace. That is safe because a steady, single,
 * well-spaced choice is the wearer's own, whatever the reply says; second-guessing
 * it on content would take their voice away.
 */
export function precheck(input: GuardInput): Decision | null {
  if (!input.replies[input.highlighted]) {
    return {
      decision: "hold",
      confidence: 1,
      reason: "That reply had not arrived yet, so nothing was spoken.",
    };
  }
  if (analyzeTrace(input.events).verdict === "calm") {
    return {
      decision: "speak",
      confidence: 0.95,
      reason: "One steady choice with no extra movement.",
    };
  }
  return null;
}

/** Used when the model cannot be reached. Holds only on a clearly erratic trace. */
export function fallbackDecision(input: GuardInput): Decision {
  if (!input.replies[input.highlighted]) {
    return {
      decision: "hold",
      confidence: 1,
      reason: "That reply had not arrived yet, so nothing was spoken.",
    };
  }
  const { verdict, score, signals } = analyzeTrace(input.events);
  if (verdict === "erratic") {
    return {
      decision: "hold",
      confidence: Math.min(0.9, 0.55 + 0.07 * score),
      reason: `Held because the input looked unsteady: ${signals.slice(0, 2).join(" and ")}.`,
    };
  }
  return {
    decision: "speak",
    confidence: verdict === "calm" ? 0.95 : 0.6,
    reason:
      verdict === "calm"
        ? "One steady choice with no extra movement."
        : "The input was a little busy but not clearly unintended, so the choice was spoken.",
  };
}
