import { describe, expect, it } from "vitest";

import { makeFidgetBurst } from "@/lib/fidget";
import { analyzeTrace, extractFeatures, fallbackDecision, normalizeTrace, precheck, SETTLE_MS } from "@/lib/guard";
import type { GestureDirection, GestureEvent, GestureType, Reply } from "@/lib/types";

const ev = (t: number, type: GestureType, direction: GestureDirection | null = null): GestureEvent => ({ t, type, direction });
const pinch = (t = 0) => ev(t, "pinch");
const swipe = (t: number, direction: GestureDirection) => ev(t, "swipe", direction);

const REPLIES: Reply[] = [
  { emoji: "👍", text: "Yes." },
  { emoji: "👎", text: "No." },
  { emoji: "❓", text: "What?" },
  { emoji: "⏳", text: "One minute." },
];

const CALM = [swipe(-900, "right"), pinch()];

const FIDGET = [
  swipe(-1150, "left"),
  swipe(-1040, "right"),
  swipe(-930, "left"),
  pinch(-820),
  swipe(-700, "up"),
  swipe(-590, "down"),
  ev(-480, "back"),
  swipe(-370, "right"),
  swipe(-250, "left"),
  swipe(-120, "up"),
  pinch(),
];

/** A fidget burst as absolute times, from its step delays. */
function timedBurst(random: () => number) {
  let at = 0;
  return makeFidgetBurst([0, 1, 2, 3], random).map((step) => {
    at += step.delay;
    return { at, type: step.type, direction: step.direction };
  });
}

/** The trace a client sends for a pinch at `pinchAt`: everything up to the end of the settle window. */
function traceAt(timed: ReturnType<typeof timedBurst>, pinchAt: number): GestureEvent[] {
  return timed.filter((e) => e.at <= pinchAt + SETTLE_MS).map((e) => ev(e.at - pinchAt, e.type, e.direction));
}

describe("normalizeTrace", () => {
  it("sorts, drops events outside the six-second window, and finds the confirming pinch", () => {
    const { events, confirm } = normalizeTrace([pinch(), swipe(-7000, "up"), swipe(-500, "left"), swipe(-2000, "up")]);
    expect(events.map((e) => e.t)).toEqual([-2000, -500, 0]);
    expect(confirm).toBe(2);
  });

  it("adds the confirming pinch if the client left it out", () => {
    const { events, confirm } = normalizeTrace([swipe(-800, "up")]);
    expect(events).toEqual([swipe(-800, "up"), pinch()]);
    expect(confirm).toBe(1);
  });

  it("keeps input after the confirming pinch without adding a second pinch", () => {
    const { events, confirm } = normalizeTrace([swipe(-900, "up"), pinch(), swipe(120, "up")]);
    expect(events).toEqual([swipe(-900, "up"), pinch(), swipe(120, "up")]);
    expect(confirm).toBe(1);
  });

  it("accepts a confirming pinch that the client stamped slightly early", () => {
    const { events, confirm } = normalizeTrace([swipe(-900, "up"), pinch(-60)]);
    expect(events).toEqual([swipe(-900, "up"), pinch(-60)]);
    expect(confirm).toBe(1);
  });

  it("takes the pinch nearest t=0 as the confirming one", () => {
    const { events, confirm } = normalizeTrace([pinch(-200), pinch(0), pinch(180)]);
    expect(events[confirm]).toEqual(pinch(0));
  });

  it("inserts a missing pinch in time order, before later input", () => {
    const { events, confirm } = normalizeTrace([swipe(-800, "up"), swipe(150, "left")]);
    expect(events.map((e) => e.t)).toEqual([-800, 0, 150]);
    expect(confirm).toBe(1);
  });

  it("drops input long after the pinch", () => {
    expect(normalizeTrace([pinch(), swipe(900, "up")]).events).toEqual([pinch()]);
  });
});

describe("extractFeatures", () => {
  it("measures a calm swipe then pinch", () => {
    expect(extractFeatures(CALM)).toMatchObject({
      total: 2,
      swipes: 1,
      pinches: 1,
      reversals: 0,
      peakPerSecond: 2,
      minGapMs: 900,
      dwellMs: 900,
      after: 0,
    });
  });

  it("measures the pause before the confirming pinch, not before the last event", () => {
    const f = extractFeatures([swipe(-900, "up"), pinch(), swipe(120, "up")]);
    expect(f).toMatchObject({ total: 3, pinches: 1, recentPinches: 1, dwellMs: 900, minGapMs: 120, after: 1 });
  });

  it("counts only quick opposite swipes as reversals", () => {
    expect(extractFeatures([swipe(-600, "left"), swipe(-400, "right"), pinch()]).reversals).toBe(1);
    expect(extractFeatures([swipe(-3000, "left"), swipe(-1000, "right"), pinch()]).reversals).toBe(0);
    expect(extractFeatures([swipe(-600, "left"), swipe(-400, "up"), pinch()]).reversals).toBe(0);
  });

  it("finds the busiest second", () => {
    expect(extractFeatures(FIDGET).peakPerSecond).toBeGreaterThanOrEqual(6);
  });
});

describe("analyzeTrace", () => {
  it("calls a single swipe then pinch calm", () => {
    expect(analyzeTrace(CALM).verdict).toBe("calm");
  });

  it("calls a lone pinch calm", () => {
    expect(analyzeTrace([pinch()]).verdict).toBe("calm");
  });

  it("calls unhurried browsing then a pinch calm", () => {
    expect(analyzeTrace([swipe(-3200, "up"), swipe(-1900, "right"), pinch()]).verdict).toBe("calm");
  });

  it("calls a fidget burst erratic and says why", () => {
    const result = analyzeTrace(FIDGET);
    expect(result.verdict).toBe("erratic");
    expect(result.signals.length).toBeGreaterThan(0);
  });

  it("calls repeated pinches erratic", () => {
    expect(analyzeTrace([swipe(-500, "up"), pinch(-300), pinch(-150), pinch()]).verdict).toBe("erratic");
  });

  it("leaves in-between input unclear rather than guessing", () => {
    // Three quick swipes and a pinch: busy, but no contradiction.
    const quick = [swipe(-750, "up"), swipe(-500, "right"), swipe(-250, "down"), pinch()];
    expect(analyzeTrace(quick).verdict).toBe("unclear");
    // One fast back-and-forth before settling.
    expect(analyzeTrace([swipe(-1300, "left"), swipe(-900, "right"), pinch()]).verdict).toBe("unclear");
  });

  it("does not call a trace calm when there was a burst earlier in the window", () => {
    const earlier = FIDGET.slice(0, -1).map((e) => ({ ...e, t: e.t - 3500 }));
    expect(analyzeTrace([...earlier, swipe(-900, "right"), pinch()]).verdict).not.toBe("calm");
  });

  it("does not hold a calm pick for one stray input just after the pinch", () => {
    // The pick is no longer plainly calm, so it goes to the model; the rules alone still speak.
    const trace = [swipe(-900, "up"), pinch(), swipe(120, "up")];
    const result = analyzeTrace(trace);
    expect(result.verdict).toBe("unclear");
    expect(result.signals).toEqual(["one more input straight after the pinch"]);
    expect(fallbackDecision({ replies: REPLIES, highlighted: 0, events: trace }).decision).toBe("speak");
  });

  it("calls a pinch that is followed by more input erratic", () => {
    // A reply highlighted a while ago, then a burst that starts with the pinch.
    const result = analyzeTrace([swipe(-1500, "up"), pinch(), swipe(110, "left"), swipe(230, "right")]);
    expect(result.verdict).toBe("erratic");
    expect(result.signals).toContain("2 more inputs straight after the pinch");
  });

  it("calls a burst erratic when its pinch comes early", () => {
    // left, right, pinch, up, down, pinch, pinch, all within a second. The first pinch is the one checked.
    const trace = [swipe(-240, "left"), swipe(-120, "right"), pinch(), swipe(110, "up"), swipe(230, "down"), pinch(340)];
    expect(analyzeTrace(trace).verdict).toBe("erratic");
    expect(precheck({ replies: REPLIES, highlighted: 1, events: trace })).toBeNull();
    expect(fallbackDecision({ replies: REPLIES, highlighted: 1, events: trace }).decision).toBe("hold");
  });

  it("classifies every generated fidget burst as erratic, at its early pinch and at its last", () => {
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      const timed = timedBurst(() => r);
      const pinches = timed.filter((e) => e.type === "pinch");
      expect(pinches).toHaveLength(2);
      for (const p of pinches) expect(analyzeTrace(traceAt(timed, p.at)).verdict).toBe("erratic");
    }
  });
});

describe("precheck", () => {
  it("speaks on a calm pick without needing the model", () => {
    expect(precheck({ replies: REPLIES, highlighted: 1, events: CALM })).toMatchObject({ decision: "speak" });
    expect(precheck({ replies: REPLIES, highlighted: 1, events: [swipe(-900, "up"), pinch(-60)] })).toMatchObject({ decision: "speak" });
  });

  it("never speaks without the model when input followed the pinch", () => {
    expect(precheck({ replies: REPLIES, highlighted: 1, events: [swipe(-900, "up"), pinch(), swipe(120, "up")] })).toBeNull();
    expect(precheck({ replies: REPLIES, highlighted: 1, events: [swipe(-1500, "up"), pinch(), pinch(200)] })).toBeNull();
  });

  it("defers to the model for anything that is not clearly calm", () => {
    expect(precheck({ replies: REPLIES, highlighted: 1, events: FIDGET })).toBeNull();
    expect(precheck({ replies: REPLIES, highlighted: 1, events: [swipe(-500, "left"), swipe(-300, "right"), pinch()] })).toBeNull();
  });

  it("holds when the highlighted slot has no reply yet", () => {
    expect(precheck({ replies: [REPLIES[0]!, null, null, null], highlighted: 2, events: CALM })).toMatchObject({
      decision: "hold",
    });
  });
});

describe("fallbackDecision", () => {
  it("holds on a clearly erratic trace", () => {
    const decision = fallbackDecision({ replies: REPLIES, highlighted: 0, events: FIDGET });
    expect(decision.decision).toBe("hold");
    expect(decision.confidence).toBeGreaterThan(0.5);
    expect(decision.confidence).toBeLessThanOrEqual(1);
    expect(decision.reason.length).toBeGreaterThan(10);
  });

  it("speaks on calm and on merely unclear traces", () => {
    expect(fallbackDecision({ replies: REPLIES, highlighted: 0, events: CALM }).decision).toBe("speak");
    const unclear = [swipe(-750, "up"), swipe(-500, "right"), swipe(-250, "down"), pinch()];
    expect(fallbackDecision({ replies: REPLIES, highlighted: 0, events: unclear }).decision).toBe("speak");
  });

  it("never speaks an empty slot", () => {
    expect(fallbackDecision({ replies: [null, null, null, null], highlighted: 0, events: CALM }).decision).toBe("hold");
  });
});
