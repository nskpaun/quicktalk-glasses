// Counter storage for rate limits and the daily token budget.
//
// One small interface, two implementations:
//   - Upstash Redis over REST, when KV_REST_API_URL/KV_REST_API_TOKEN or
//     UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN are set. Counters are shared
//     by every server instance, so the limits hold across the deployment.
//   - In memory, otherwise. WEAKER: each server process (each serverless instance)
//     keeps its own counters and loses them on restart or cold start. That is fine
//     for local development and a single long-running process. On Vercel it would
//     mean the daily token cap, the rate limit and the passcode lockout are enforced
//     per instance and reset on every cold start, which is not a limit at all. So on
//     Vercel the model-backed endpoints refuse to run on the in-memory store (see
//     limitsEnforced) unless QUICKTALK_ALLOW_MEMORY_LIMITS=1 says the weaker limits
//     are accepted.

export interface CounterStore {
  readonly kind: "upstash" | "memory";
  /** Add `by` to the counter. The expiry is set when the key is first created. Returns the new value. */
  incr(key: string, by: number, ttlSeconds: number): Promise<number>;
  /** Current value, or 0 if the key is missing or expired. */
  get(key: string): Promise<number>;
}

export class MemoryStore implements CounterStore {
  readonly kind = "memory" as const;
  private entries = new Map<string, { value: number; expiresAt: number }>();

  constructor(private now: () => number = Date.now) {}

  async incr(key: string, by: number, ttlSeconds: number): Promise<number> {
    const now = this.now();
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= now) {
      if (this.entries.size > 10_000) this.sweep(now);
      this.entries.set(key, { value: by, expiresAt: now + ttlSeconds * 1000 });
      return by;
    }
    entry.value += by;
    return entry.value;
  }

  async get(key: string): Promise<number> {
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= this.now()) return 0;
    return entry.value;
  }

  private sweep(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }
}

export class UpstashStore implements CounterStore {
  readonly kind = "upstash" as const;

  constructor(
    private url: string,
    private token: string,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(path: string, body: unknown): Promise<unknown> {
    const response = await this.fetchImpl(`${this.url.replace(/\/+$/, "")}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Upstash request failed with status ${response.status}`);
    return response.json();
  }

  async incr(key: string, by: number, ttlSeconds: number): Promise<number> {
    // EXPIRE ... NX only sets the expiry if the key has none, so the window is fixed
    // from the first increment and later increments do not extend it.
    const result = (await this.call("/pipeline", [
      ["INCRBY", key, by],
      ["EXPIRE", key, ttlSeconds, "NX"],
    ])) as Array<{ result?: unknown; error?: string }>;
    const value = Number(result[0]?.result);
    if (!Number.isFinite(value)) throw new Error("Upstash INCRBY returned no number");
    return value;
  }

  async get(key: string): Promise<number> {
    const result = (await this.call("", ["GET", key])) as { result?: unknown };
    const value = Number(result.result ?? 0);
    return Number.isFinite(value) ? value : 0;
  }
}

let cached: CounterStore | null = null;

function upstashCredentials(env: Record<string, string | undefined>): { url: string; token: string } | null {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

export function getStore(): CounterStore {
  if (cached) return cached;
  const credentials = upstashCredentials(process.env);
  cached = credentials ? new UpstashStore(credentials.url, credentials.token) : new MemoryStore();
  return cached;
}

/**
 * Whether the spend limits can actually be enforced where this server is running.
 * False on Vercel without a shared store, unless the weaker per-instance limits were
 * accepted explicitly. Routes that spend model tokens must refuse when this is false.
 */
export function limitsEnforced(env: Record<string, string | undefined> = process.env): boolean {
  if (upstashCredentials(env)) return true;
  if (!env.VERCEL) return true;
  return env.QUICKTALK_ALLOW_MEMORY_LIMITS === "1";
}
