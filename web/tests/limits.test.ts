import { describe, expect, it } from "vitest";

import {
  countAuthAttempt,
  countTokens,
  dailyTokenCap,
  DEFAULT_DAILY_TOKEN_CAP,
  releaseAuthAttempt,
  hitRateLimit,
  RATE,
  recordTokens,
  tokensRemaining,
} from "@/lib/server/limits";
import { limitsEnforced, MemoryStore, UpstashStore, type CounterStore } from "@/lib/server/store";
import { LIMITS, parseIntentRequest, parseRepliesRequest } from "@/lib/validate";

const T0 = Date.UTC(2026, 11, 7, 12, 0, 0);

describe("MemoryStore", () => {
  it("counts up and expires", async () => {
    let now = T0;
    const store = new MemoryStore(() => now);
    expect(await store.incr("k", 2, 10)).toBe(2);
    expect(await store.incr("k", 3, 10)).toBe(5);
    expect(await store.get("k")).toBe(5);
    now += 10_000;
    expect(await store.get("k")).toBe(0);
    expect(await store.incr("k", 1, 10)).toBe(1);
  });
});

describe("UpstashStore", () => {
  it("sends INCRBY and EXPIRE NX in one pipeline with the bearer token", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify([{ result: 7 }, { result: 1 }]));
    }) as unknown as typeof fetch;
    const store = new UpstashStore("https://example.upstash.io/", "tok", fakeFetch);
    expect(await store.incr("k", 7, 60)).toBe(7);
    expect(calls[0]!.url).toBe("https://example.upstash.io/pipeline");
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual([
      ["INCRBY", "k", 7],
      ["EXPIRE", "k", 60, "NX"],
    ]);
  });

  it("reads a counter and treats a missing key as zero", async () => {
    const replies = [{ result: "42" }, { result: null }];
    const fakeFetch = (async () => new Response(JSON.stringify(replies.shift()))) as unknown as typeof fetch;
    const store = new UpstashStore("https://example.upstash.io", "tok", fakeFetch);
    expect(await store.get("k")).toBe(42);
    expect(await store.get("k")).toBe(0);
  });

  it("throws when the store answers with an error, so callers can fail closed", async () => {
    const fakeFetch = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    const store = new UpstashStore("https://example.upstash.io", "tok", fakeFetch);
    await expect(store.incr("k", 1, 60)).rejects.toThrow();
    await expect(store.get("k")).rejects.toThrow();
  });
});

describe("rate limit", () => {
  it("allows up to the maximum per window, per id, then refuses", async () => {
    const store = new MemoryStore(() => T0);
    for (let i = 0; i < 3; i++) expect((await hitRateLimit(store, "api", "1.1.1.1", 3, 60, T0)).ok).toBe(true);
    const refused = await hitRateLimit(store, "api", "1.1.1.1", 3, 60, T0);
    expect(refused.ok).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThan(0);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect((await hitRateLimit(store, "api", "2.2.2.2", 3, 60, T0)).ok).toBe(true);
  });

  it("starts fresh in the next window", async () => {
    let now = T0;
    const store = new MemoryStore(() => now);
    await hitRateLimit(store, "api", "ip", 1, 60, now);
    expect((await hitRateLimit(store, "api", "ip", 1, 60, now)).ok).toBe(false);
    now += 60_000;
    expect((await hitRateLimit(store, "api", "ip", 1, 60, now)).ok).toBe(true);
  });
});

/** A store where every call takes a network round trip, like Upstash. The increment itself is atomic. */
class SlowStore implements CounterStore {
  readonly kind = "upstash" as const;
  private inner = new MemoryStore(() => T0);
  private wait = () => new Promise((resolve) => setTimeout(resolve, 5));
  async incr(key: string, by: number, ttl: number): Promise<number> {
    await this.wait();
    const value = await this.inner.incr(key, by, ttl);
    await this.wait();
    return value;
  }
  async get(key: string): Promise<number> {
    await this.wait();
    return this.inner.get(key);
  }
}

describe("passcode attempts", () => {
  it("locks an address out after the allowed number of wrong attempts, and only that address", async () => {
    const store = new MemoryStore(() => T0);
    for (let i = 0; i < RATE.authFailures.max; i++) expect(await countAuthAttempt(store, "ip", T0)).toBe(true);
    expect(await countAuthAttempt(store, "ip", T0)).toBe(false);
    expect(await countAuthAttempt(store, "other", T0)).toBe(true);
  });

  it("does not count attempts that turned out to be correct", async () => {
    const store = new MemoryStore(() => T0);
    for (let i = 0; i < RATE.authFailures.max * 5; i++) {
      expect(await countAuthAttempt(store, "ip", T0)).toBe(true);
      await releaseAuthAttempt(store, "ip", T0);
    }
  });

  it("holds the limit when the attempts arrive in parallel over a slow store", async () => {
    const store = new SlowStore();
    const results = await Promise.all(Array.from({ length: 300 }, () => countAuthAttempt(store, "ip", T0)));
    expect(results.filter(Boolean)).toHaveLength(RATE.authFailures.max);
  });

  it("stays locked once the wrong attempts are used up, however many refused attempts are released", async () => {
    const store = new MemoryStore(() => T0);
    for (let i = 0; i < RATE.authFailures.max; i++) await countAuthAttempt(store, "ip", T0);
    for (let i = 0; i < 20; i++) {
      expect(await countAuthAttempt(store, "ip", T0)).toBe(false);
      await releaseAuthAttempt(store, "ip", T0);
    }
  });

  it("starts fresh in the next window", async () => {
    const store = new MemoryStore(() => T0);
    for (let i = 0; i <= RATE.authFailures.max; i++) await countAuthAttempt(store, "ip", T0);
    expect(await countAuthAttempt(store, "ip", T0 + RATE.authFailures.windowSeconds * 1000)).toBe(true);
  });
});

describe("limitsEnforced", () => {
  it("is true off Vercel, where one process holds the counters", () => {
    expect(limitsEnforced({})).toBe(true);
  });

  it("is false on Vercel without a shared store", () => {
    expect(limitsEnforced({ VERCEL: "1" })).toBe(false);
    expect(limitsEnforced({ VERCEL: "1", UPSTASH_REDIS_REST_URL: "https://x.upstash.io" })).toBe(false);
  });

  it("is true on Vercel with Upstash credentials, or with the explicit opt-in", () => {
    expect(limitsEnforced({ VERCEL: "1", UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" })).toBe(true);
    expect(limitsEnforced({ VERCEL: "1", KV_REST_API_URL: "https://x.upstash.io", KV_REST_API_TOKEN: "t" })).toBe(true);
    expect(limitsEnforced({ VERCEL: "1", QUICKTALK_ALLOW_MEMORY_LIMITS: "1" })).toBe(true);
  });
});

describe("daily token budget", () => {
  it("reads the cap from the environment with a safe default", () => {
    expect(dailyTokenCap({})).toBe(DEFAULT_DAILY_TOKEN_CAP);
    expect(dailyTokenCap({ QUICKTALK_DAILY_TOKEN_CAP: "5000" })).toBe(5000);
    expect(dailyTokenCap({ QUICKTALK_DAILY_TOKEN_CAP: "0" })).toBe(0);
    expect(dailyTokenCap({ QUICKTALK_DAILY_TOKEN_CAP: "lots" })).toBe(DEFAULT_DAILY_TOKEN_CAP);
    expect(dailyTokenCap({ QUICKTALK_DAILY_TOKEN_CAP: "-5" })).toBe(DEFAULT_DAILY_TOKEN_CAP);
  });

  it("runs down as tokens are recorded and resets on the next UTC day", async () => {
    let now = T0;
    const store = new MemoryStore(() => now);
    expect(await tokensRemaining(store, 1000, now)).toBe(1000);
    await recordTokens(store, 400, now);
    expect(await tokensRemaining(store, 1000, now)).toBe(600);
    await recordTokens(store, 700, now);
    expect(await tokensRemaining(store, 1000, now)).toBe(0);
    now += 24 * 60 * 60 * 1000;
    expect(await tokensRemaining(store, 1000, now)).toBe(1000);
  });

  it("counts input, output and cache tokens from response.usage", () => {
    expect(countTokens(null)).toBe(0);
    expect(countTokens({ input_tokens: 100, output_tokens: 50 })).toBe(150);
    expect(
      countTokens({ input_tokens: 10, output_tokens: 50, cache_creation_input_tokens: 600, cache_read_input_tokens: null }),
    ).toBe(660);
  });

  it("charges every attempt when a fallback model ran", () => {
    const usage = {
      input_tokens: 100,
      output_tokens: 40,
      iterations: [
        { type: "message", input_tokens: 100, output_tokens: 5 },
        { type: "fallback_message", input_tokens: 100, output_tokens: 40 },
      ],
    };
    expect(countTokens(usage)).toBe(245);
  });
});

describe("request validation", () => {
  const persona = { name: "Luke", about: "Luke is 35." };
  const replies = [{ emoji: "👍", text: "Yes." }, null, null, null];
  const events = [{ t: 0, type: "pinch", direction: null }];

  it("accepts a well-formed replies request and defaults history", () => {
    const parsed = parseRepliesRequest(JSON.stringify({ heard: " Hi Luke ", persona }));
    expect(parsed).toEqual({ ok: true, data: { heard: "Hi Luke", persona, history: [] } });
  });

  it("rejects oversized heard, about, history and avoid", () => {
    const base = { heard: "Hi", persona, history: [] };
    const bad = [
      { ...base, heard: "x".repeat(LIMITS.heardChars + 1) },
      { ...base, persona: { name: "Luke", about: "x".repeat(LIMITS.personaAboutChars + 1) } },
      { ...base, persona: { name: "x".repeat(LIMITS.personaNameChars + 1), about: "" } },
      { ...base, history: Array.from({ length: LIMITS.historyTurns + 1 }, () => ({ heard: "a", said: null })) },
      { ...base, history: [{ heard: "a", said: "x".repeat(LIMITS.saidChars + 1) }] },
      { ...base, avoid: Array.from({ length: LIMITS.avoidItems + 1 }, () => "a") },
      { ...base, heard: "   " },
      { heard: "Hi" },
    ];
    for (const body of bad) {
      const parsed = parseRepliesRequest(JSON.stringify(body));
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.status).toBe(400);
    }
  });

  it("rejects a body over the byte limit before parsing it", () => {
    const parsed = parseRepliesRequest(JSON.stringify({ heard: "Hi", persona, junk: "x".repeat(LIMITS.bodyBytes) }));
    expect(parsed).toMatchObject({ ok: false, status: 413 });
  });

  it("rejects text that is not JSON", () => {
    expect(parseRepliesRequest("not json")).toMatchObject({ ok: false, status: 400 });
  });

  it("accepts a well-formed intent request and fills a missing direction with null", () => {
    const parsed = parseIntentRequest(
      JSON.stringify({ heard: "Hi", replies, highlighted: 0, events: [{ t: -500, type: "swipe", direction: "up" }, { t: 0, type: "pinch" }], history: [] }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.data.events[1]).toEqual({ t: 0, type: "pinch", direction: null });
  });

  it("rejects malformed intent requests", () => {
    const base = { heard: "Hi", replies, highlighted: 0, events, history: [] };
    const bad = [
      { ...base, highlighted: 4 },
      { ...base, highlighted: 1.5 },
      { ...base, replies: replies.slice(0, 3) },
      { ...base, events: [] },
      { ...base, events: Array.from({ length: LIMITS.events + 1 }, () => events[0]) },
      { ...base, events: [{ t: 0, type: "wave", direction: null }] },
      { ...base, events: [{ t: -LIMITS.eventWindowMs - 1, type: "pinch", direction: null }] },
      { ...base, events: [{ t: "0", type: "pinch", direction: null }] },
      { ...base, replies: [{ emoji: "👍", text: "x".repeat(LIMITS.replyTextChars + 1) }, null, null, null] },
    ];
    for (const body of bad) expect(parseIntentRequest(JSON.stringify(body)).ok).toBe(false);
  });
});
