// Per-IP rate limits and the daily token budget, on top of a CounterStore.

import type { CounterStore } from "./store";

export const DEFAULT_DAILY_TOKEN_CAP = 2_000_000;

export const RATE = {
  // Model-backed endpoints, per IP. A conversation turn is one /api/replies call
  // and usually one /api/intent call.
  api: { max: 40, windowSeconds: 60 },
  // Wrong passcode attempts, per IP, across /api/unlock and Bearer auth.
  authFailures: { max: 8, windowSeconds: 600 },
} as const;

export type RateResult = { ok: boolean; retryAfterSeconds: number };

/** Fixed-window counter. Counts this request and reports whether it is within the limit. */
export async function hitRateLimit(
  store: CounterStore,
  bucket: string,
  id: string,
  max: number,
  windowSeconds: number,
  now: number = Date.now(),
): Promise<RateResult> {
  const windowIndex = Math.floor(now / 1000 / windowSeconds);
  const key = `qt:rl:${bucket}:${id}:${windowIndex}`;
  const count = await store.incr(key, 1, windowSeconds);
  const windowEnds = (windowIndex + 1) * windowSeconds;
  return { ok: count <= max, retryAfterSeconds: Math.max(1, Math.ceil(windowEnds - now / 1000)) };
}

function authAttemptKey(ip: string, now: number): string {
  const { windowSeconds } = RATE.authFailures;
  return `qt:authfail:${ip}:${Math.floor(now / 1000 / windowSeconds)}`;
}

/**
 * Count a passcode attempt for this IP BEFORE the passcode is compared, and report
 * whether the attempt may be compared at all. Counting first makes the limit hold for
 * requests sent in parallel: the store's increment is atomic, so each request gets its
 * own count, and none of them can be checked against a total the others have not
 * reached yet.
 *
 * Only an attempt that was compared and found wrong keeps its count. Every other
 * attempt (correct, or refused before comparing) gives it back with
 * releaseAuthAttempt, so the counter holds wrong attempts plus attempts in progress.
 * Pass the same `now` to both calls.
 *
 * Side effect of counting attempts in progress: more than RATE.authFailures.max
 * passcode checks from one address at the same instant can see some refused, even with
 * the right passcode. Nothing is left behind; the next request is unaffected.
 */
export async function countAuthAttempt(store: CounterStore, ip: string, now: number = Date.now()): Promise<boolean> {
  const count = await store.incr(authAttemptKey(ip, now), 1, RATE.authFailures.windowSeconds);
  return count <= RATE.authFailures.max;
}

/** Give back the count taken by an attempt that was not a wrong guess. */
export async function releaseAuthAttempt(store: CounterStore, ip: string, now: number = Date.now()): Promise<void> {
  await store.incr(authAttemptKey(ip, now), -1, RATE.authFailures.windowSeconds);
}

export function dailyTokenCap(env: Record<string, string | undefined> = process.env): number {
  const raw = env.QUICKTALK_DAILY_TOKEN_CAP;
  if (!raw) return DEFAULT_DAILY_TOKEN_CAP;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : DEFAULT_DAILY_TOKEN_CAP;
}

function dayKey(now: number): string {
  return `qt:tokens:${new Date(now).toISOString().slice(0, 10)}`; // UTC day
}

/** Tokens left in today's budget (UTC day). Never negative. */
export async function tokensRemaining(store: CounterStore, cap: number, now: number = Date.now()): Promise<number> {
  return Math.max(0, cap - (await store.get(dayKey(now))));
}

/**
 * Add a finished request's tokens to today's total.
 * The budget is checked before a request and charged after it, so requests already
 * in flight when the cap is reached can overshoot it by their own size. max_tokens
 * and the input limits keep that overshoot small.
 */
export async function recordTokens(store: CounterStore, tokens: number, now: number = Date.now()): Promise<void> {
  if (tokens > 0) await store.incr(dayKey(now), Math.ceil(tokens), 2 * 24 * 60 * 60);
}

type UsageLike = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  iterations?: unknown;
};

function sumUsage(u: UsageLike): number {
  return (
    (u.input_tokens ?? 0) +
    (u.output_tokens ?? 0) +
    (u.cache_creation_input_tokens ?? 0) +
    (u.cache_read_input_tokens ?? 0)
  );
}

/**
 * Total tokens for one response, counted from response.usage.
 * Cache reads and writes count in full: the cap is a blunt spend guard, not a bill.
 * When a refusal fallback ran, usage.iterations lists every attempt, and the larger
 * of the two totals is charged so a declined attempt is not missed.
 */
export function countTokens(usage: UsageLike | null | undefined): number {
  if (!usage) return 0;
  const top = sumUsage(usage);
  if (!Array.isArray(usage.iterations)) return top;
  const iterations = (usage.iterations as UsageLike[]).reduce((total, entry) => total + sumUsage(entry), 0);
  return Math.max(top, iterations);
}
