// The route handlers, called directly with Request objects. Mock mode, so no model call.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PASSCODE = "test-passcode-for-vitest";
const ENV_NAMES = [
  "QUICKTALK_PASSCODE",
  "QUICKTALK_SESSION_SECRET",
  "QUICKTALK_MOCK",
  "QUICKTALK_ALLOW_MEMORY_LIMITS",
  "VERCEL",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
];

const REPLIES = [
  { emoji: "💼", text: "I work hard and I like helping people." },
  { emoji: "🤔", text: "Can you ask that another way?" },
  { emoji: "⏳", text: "I need a moment to think." },
  { emoji: "🙂", text: "I'm a little nervous, but I'm ready." },
];

type Event = { t: number; type: string; direction: string | null };
const swipe = (t: number, direction: string): Event => ({ t, type: "swipe", direction });
const pinch = (t = 0): Event => ({ t, type: "pinch", direction: null });

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.0.1", ...headers },
    body: JSON.stringify(body),
  });
}

const bearer = (passcode = PASSCODE) => ({ Authorization: `Bearer ${passcode}` });

beforeEach(() => {
  // Each test gets its own module instances, so its own counter store.
  vi.resetModules();
  for (const name of ENV_NAMES) delete process.env[name];
  process.env.QUICKTALK_PASSCODE = PASSCODE;
  process.env.QUICKTALK_SESSION_SECRET = "test-session-secret-for-vitest";
  process.env.QUICKTALK_MOCK = "1";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const name of ENV_NAMES) delete process.env[name];
});

describe("POST /api/intent (mock mode)", () => {
  async function decide(events: Event[]) {
    const { POST } = await import("@/app/api/intent/route");
    const response = await POST(post("/api/intent", { heard: "Why do you want this job?", replies: REPLIES, highlighted: 0, events, history: [] }, bearer()));
    expect(response.status).toBe(200);
    return { body: (await response.json()) as { decision: string; reason: string }, source: response.headers.get("X-QuickTalk-Guard-Source") };
  }

  it("speaks on a single calm swipe then pinch", async () => {
    const { body, source } = await decide([swipe(-900, "up"), pinch()]);
    expect(body.decision).toBe("speak");
    expect(source).toBe("precheck");
  });

  it("speaks on a calm pick with one stray input just after the pinch", async () => {
    const { body } = await decide([swipe(-900, "up"), pinch(), swipe(120, "up")]);
    expect(body.decision).toBe("speak");
  });

  it("speaks on a calm pick whose pinch was stamped slightly early", async () => {
    const { body, source } = await decide([swipe(-900, "up"), pinch(-60)]);
    expect(body.decision).toBe("speak");
    expect(source).toBe("precheck");
  });

  it("holds a burst whose pinch came early, with the rest of the burst after it", async () => {
    const { body } = await decide([swipe(-240, "left"), swipe(-120, "right"), pinch(), swipe(110, "up"), swipe(230, "down"), pinch(340)]);
    expect(body.decision).toBe("hold");
  });
});

describe("passcode attempts over HTTP", () => {
  it("does not count correct Bearer requests, then locks out after eight wrong ones", async () => {
    const { POST } = await import("@/app/api/intent/route");
    const body = { heard: "Hi", replies: REPLIES, highlighted: 0, events: [pinch()], history: [] };
    for (let i = 0; i < 20; i++) expect((await POST(post("/api/intent", body, bearer()))).status).toBe(200);
    for (let i = 0; i < 8; i++) expect((await POST(post("/api/intent", body, bearer("wrong")))).status).toBe(401);
    expect((await POST(post("/api/intent", body, bearer("wrong")))).status).toBe(429);
    // Locked out means locked out: the right passcode is refused too, so guessing on cannot pay off.
    expect((await POST(post("/api/intent", body, bearer()))).status).toBe(429);
    // Another address is unaffected.
    expect((await POST(post("/api/intent", body, { ...bearer(), "x-forwarded-for": "10.0.0.2" }))).status).toBe(200);
  });

  it("holds the limit for parallel guesses when the store is a network round trip away", async () => {
    // A stand-in for Upstash's REST API with 20 ms latency each way.
    const counters = new Map<string, number>();
    const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      await pause();
      const body = JSON.parse(init.body as string) as unknown[];
      let result: unknown;
      if (String(url).endsWith("/pipeline")) {
        const [, key, by] = (body as [string, string, number][])[0]!;
        counters.set(key, (counters.get(key) ?? 0) + by);
        result = [{ result: counters.get(key) }, { result: 1 }];
      } else {
        result = { result: counters.get((body as string[])[1]!) ?? null };
      }
      await pause();
      return new Response(JSON.stringify(result));
    });
    process.env.UPSTASH_REDIS_REST_URL = "https://fake.upstash.invalid";
    process.env.UPSTASH_REDIS_REST_TOKEN = "fake-token";

    const { POST } = await import("@/app/api/unlock/route");
    const responses = await Promise.all(
      Array.from({ length: 300 }, (_, i) => POST(post("/api/unlock", { passcode: `guess-${i}` }))),
    );
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(8);
    expect(statuses.filter((s) => s === 429)).toHaveLength(292);

    // With the right passcode among the parallel guesses, still at most eight are compared at all.
    const mixed = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        POST(post("/api/unlock", { passcode: i === 49 ? PASSCODE : `guess-${i}` }, { "x-forwarded-for": "10.0.0.3" })),
      ),
    );
    expect(mixed.filter((r) => r.status !== 429).length).toBeLessThanOrEqual(8);
    expect(mixed.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(42);
  });

  it("leaves nothing counted after a burst of correct requests, even if some were refused", async () => {
    const counters = new Map<string, number>();
    const pause = () => new Promise((resolve) => setTimeout(resolve, 10));
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      await pause();
      const [, key, by] = (JSON.parse(init.body as string) as [string, string, number][])[0]!;
      counters.set(key, (counters.get(key) ?? 0) + by);
      const value = counters.get(key);
      await pause();
      return new Response(JSON.stringify([{ result: value }, { result: 1 }]));
    });
    process.env.UPSTASH_REDIS_REST_URL = "https://fake.upstash.invalid";
    process.env.UPSTASH_REDIS_REST_TOKEN = "fake-token";

    const { POST } = await import("@/app/api/unlock/route");
    const burst = await Promise.all(Array.from({ length: 30 }, () => POST(post("/api/unlock", { passcode: PASSCODE }))));
    // More checks at one instant than the limit: the first eight pass, the rest are refused for now.
    expect(burst.filter((r) => r.status === 200)).toHaveLength(8);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(22);
    expect([...counters.values()]).toEqual([0]);

    // Nothing lingers: the next request passes and all eight wrong attempts are still available.
    expect((await POST(post("/api/unlock", { passcode: PASSCODE }))).status).toBe(200);
    for (let i = 0; i < 8; i++) expect((await POST(post("/api/unlock", { passcode: "wrong" }))).status).toBe(401);
    expect((await POST(post("/api/unlock", { passcode: "wrong" }))).status).toBe(429);
    expect((await POST(post("/api/unlock", { passcode: PASSCODE }))).status).toBe(429);
    expect([...counters.values()]).toEqual([8]);
  });

  it("refuses the attempt when the store cannot be reached", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 503 }));
    process.env.UPSTASH_REDIS_REST_URL = "https://fake.upstash.invalid";
    process.env.UPSTASH_REDIS_REST_TOKEN = "fake-token";
    const { POST } = await import("@/app/api/unlock/route");
    const response = await POST(post("/api/unlock", { passcode: PASSCODE }));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "limit", detail: "limit store unavailable" });
  });

  it("unlocks with the right passcode and sets the session cookie", async () => {
    const { POST } = await import("@/app/api/unlock/route");
    const response = await POST(post("/api/unlock", { passcode: PASSCODE }));
    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie")).toMatch(/^qt_session=v1\./);
  });
});

describe("a Vercel deployment with no shared limit store", () => {
  const replies = { heard: "Hi Luke", persona: { name: "Luke", about: "" }, history: [] };

  it("refuses model-backed replies instead of running with per-instance limits", async () => {
    process.env.VERCEL = "1";
    delete process.env.QUICKTALK_MOCK;
    const { POST } = await import("@/app/api/replies/route");
    const response = await POST(post("/api/replies", replies, bearer()));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "limit", detail: "limit store not configured" });
  });

  it("answers the guard from the rules, without a model call", async () => {
    process.env.VERCEL = "1";
    delete process.env.QUICKTALK_MOCK;
    const { POST } = await import("@/app/api/intent/route");
    const events = [swipe(-750, "up"), swipe(-500, "right"), swipe(-250, "down"), pinch()];
    const response = await POST(post("/api/intent", { heard: "Hi", replies: REPLIES, highlighted: 0, events, history: [] }, bearer()));
    expect(response.status).toBe(200);
    expect(response.headers.get("X-QuickTalk-Guard-Source")).toBe("fallback");
  });

  it("still serves mock mode, which spends nothing", async () => {
    process.env.VERCEL = "1";
    const { POST } = await import("@/app/api/replies/route");
    const response = await POST(post("/api/replies", replies, bearer()));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("event: done");
  });
});
