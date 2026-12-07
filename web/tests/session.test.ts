// The web prototype's state machine, run against the real route handlers in mock mode.
// fetch is replaced by a function that calls the handlers directly; timers are faked.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HOLD_CALM_MS, Session } from "@/lib/client/session";
import { SETTLE_MS } from "@/lib/guard";

const PASSCODE = "test-passcode-for-vitest";
const INTERVIEW = "Why do you want this job?";

let session: Session;
let intentBodies: { events: { t: number; type: string }[]; replies: unknown[] }[];

beforeEach(async () => {
  vi.resetModules();
  process.env.QUICKTALK_PASSCODE = PASSCODE;
  process.env.QUICKTALK_SESSION_SECRET = "test-session-secret-for-vitest";
  process.env.QUICKTALK_MOCK = "1";
  vi.useFakeTimers();

  const replies = await import("@/app/api/replies/route");
  const intent = await import("@/app/api/intent/route");
  intentBodies = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const request = new Request(`http://localhost${url}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${PASSCODE}` },
    });
    if (url === "/api/intent") {
      intentBodies.push(JSON.parse(init.body as string));
      return intent.POST(request);
    }
    return replies.POST(request);
  });
  session = new Session();
});

afterEach(() => {
  session.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const name of ["QUICKTALK_PASSCODE", "QUICKTALK_SESSION_SECRET", "QUICKTALK_MOCK"]) delete process.env[name];
});

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const state = () => session.getSnapshot();
const shown = () => state().replies.filter(Boolean).length;

/** Say something to the wearer and wait until all four replies are on screen. */
async function hearAndWait(text: string) {
  session.hear(text);
  await wait(1500);
  expect(shown()).toBe(4);
  expect(state().streaming).toBe(false);
  expect(state().phase).toBe("choosing");
}

describe("a deliberate pick", () => {
  it("is spoken after the settle window, with the pinch at t=0 in the trace", async () => {
    await hearAndWait("Hi Luke! How are you today?");
    session.gesture("swipe", "up");
    await wait(900);
    session.gesture("pinch");
    expect(state().phase).toBe("checking");

    // Nothing is decided until the settle window has passed.
    await wait(SETTLE_MS - 50);
    expect(intentBodies).toHaveLength(0);
    await wait(100);
    expect(state().phase).toBe("speaking");
    expect(state().speaking?.text).toBe("Hi! Good to see you.");
    expect(state().guard?.source).toBe("precheck");
    expect(intentBodies[0]!.events.map((e) => [e.t, e.type])).toEqual([[-900, "swipe"], [0, "pinch"]]);
  });
});

describe("a burst whose pinch comes early", () => {
  it("is held, with the input after the pinch in the trace; a calm pick afterwards is spoken", async () => {
    await hearAndWait(INTERVIEW);

    // Fidgeting by hand: left, right, pinch, up, down, pinch, pinch in under a second.
    const burst: [string, string | null][] = [["swipe", "left"], ["swipe", "right"], ["pinch", null], ["swipe", "up"], ["swipe", "down"], ["pinch", null], ["pinch", null]];
    for (const [type, direction] of burst) {
      session.gesture(type as "swipe" | "pinch", direction as "left" | null);
      await wait(110);
    }
    await wait(SETTLE_MS);

    expect(state().phase).toBe("hold");
    expect(state().speaking).toBeNull();
    expect(state().history).toEqual([]);
    expect(state().guard?.decision.decision).toBe("hold");
    // One check, made on the first pinch, and it saw what followed that pinch.
    expect(intentBodies).toHaveLength(1);
    expect(intentBodies[0]!.events.filter((e) => e.t > 0).length).toBeGreaterThanOrEqual(2);
    expect(intentBodies[0]!.events.filter((e) => e.t === 0 && e.type === "pinch")).toHaveLength(1);

    // Quiet for long enough: the hold clears and the same replies are there to choose from.
    await wait(HOLD_CALM_MS + 50);
    expect(state().phase).toBe("choosing");
    expect(shown()).toBe(4);

    session.gesture("swipe", "down");
    await wait(800);
    session.gesture("pinch");
    await wait(SETTLE_MS + 50);
    expect(state().phase).toBe("speaking");
    expect(state().speaking?.text).toBe("I need a moment to think.");
    expect(state().history).toEqual([{ heard: INTERVIEW, said: "I need a moment to think." }]);
    // The burst that caused the hold is not counted against the calm pick.
    expect(intentBodies[1]!.events.map((e) => e.t)).toEqual([-800, 0]);
  });

  it("is held when it comes from the Fidget control", async () => {
    await hearAndWait(INTERVIEW);
    session.fidget();
    await wait(2000);
    expect(state().phase).toBe("hold");
    expect(state().fidgeting).toBe(false);
    expect(state().guard?.decision.decision).toBe("hold");
    expect(state().speaking).toBeNull();
  });

  it("is held when a reply was highlighted earlier and the burst starts with the pinch", async () => {
    await hearAndWait(INTERVIEW);
    session.gesture("swipe", "up");
    await wait(1500);
    session.gesture("pinch");
    await wait(110);
    session.gesture("swipe", "left");
    await wait(110);
    session.gesture("swipe", "right");
    await wait(SETTLE_MS);
    expect(state().phase).toBe("hold");
    expect(state().speaking).toBeNull();
  });
});

describe("a pinch while replies are still arriving", () => {
  it("keeps the stream going, so a held pick leaves the full set to choose from", async () => {
    session.hear(INTERVIEW);
    await wait(500);
    expect(shown()).toBeGreaterThanOrEqual(1);
    expect(shown()).toBeLessThan(4);
    expect(state().streaming).toBe(true);

    for (const direction of ["up", "down", "up", "down", "up"] as const) {
      session.gesture("swipe", direction);
      await wait(70);
    }
    session.gesture("pinch");
    await wait(SETTLE_MS + 50);
    expect(state().phase).toBe("hold");

    await wait(HOLD_CALM_MS + 50);
    expect(state().phase).toBe("choosing");
    expect(shown()).toBe(4);
    expect(state().streaming).toBe(false);
  });

  it("stops the stream once the pick is spoken", async () => {
    session.hear(INTERVIEW);
    await wait(50);
    expect(shown()).toBe(1);
    session.gesture("swipe", "up");
    await wait(200);
    session.gesture("pinch");
    expect(state().streaming).toBe(true);
    await wait(SETTLE_MS + 10);
    expect(state().phase).toBe("speaking");
    expect(state().streaming).toBe(false);
    expect(state().speaking?.text).toBe("I work hard and I like helping people.");

    // The mock would have sent its last reply by now had the stream not been cancelled.
    const atSpeak = shown();
    expect(atSpeak).toBeLessThan(4);
    await wait(400);
    expect(shown()).toBe(atSpeak);
  });
});
