// Request plumbing shared by the API routes: JSON responses, client IP, the auth
// gate, and the spend gate.

import { passcodeMatches, readBearer, readCookie, SESSION_COOKIE, verifySession } from "./auth";
import { countAuthAttempt, dailyTokenCap, releaseAuthAttempt, hitRateLimit, RATE, tokensRemaining } from "./limits";
import { getStore, limitsEnforced } from "./store";

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

export const unauthorized = () => json({ error: "unauthorized" }, 401);

export const limited = (detail: string, retryAfterSeconds?: number) =>
  json(
    { error: "limit", detail },
    429,
    retryAfterSeconds ? { "Retry-After": String(retryAfterSeconds) } : {},
  );

/**
 * Best available client address. On Vercel the platform sets x-forwarded-for and a
 * client cannot override it. Behind no proxy at all (local runs) a client can send
 * its own value, so per-IP limits are only as trustworthy as the proxy in front.
 */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "local";
}

export function isMock(): boolean {
  return process.env.QUICKTALK_MOCK === "1";
}

/**
 * Check a passcode sent by a client, under the per-IP attempt limit. Shared by Bearer
 * auth and /api/unlock. Returns null when the passcode is right and the address is not
 * locked out, otherwise the response to send.
 *
 * The attempt is counted before the comparison (see countAuthAttempt), so parallel
 * guesses cannot get past the limit: at most RATE.authFailures.max wrong passcodes per
 * address are ever compared in a window. Once that many have failed, every attempt
 * from the address is refused, the right passcode included. If the store cannot be
 * reached the attempt is refused: unlimited guesses are worse than a failed sign-in.
 */
export async function checkPasscode(request: Request, candidate: string | null, passcode: string): Promise<Response | null> {
  const store = getStore();
  const ip = clientIp(request);
  const now = Date.now();
  let mayCompare: boolean;
  try {
    mayCompare = await countAuthAttempt(store, ip, now);
  } catch (error) {
    console.error("[quicktalk] limit store unavailable during auth", error);
    return limited("limit store unavailable");
  }

  // A wrong guess keeps its count.
  if (mayCompare && (candidate === null || !passcodeMatches(candidate, passcode))) return unauthorized();

  // Correct, or refused without being compared: not a wrong guess, so give the count
  // back. If that fails the address has one attempt fewer for the rest of the window.
  await releaseAuthAttempt(store, ip, now).catch((error) =>
    console.error("[quicktalk] could not release a passcode attempt", error),
  );
  return mayCompare ? null : limited("too many failed passcode attempts; try again later");
}

/**
 * Auth gate. Returns null when the request may proceed, otherwise the response to send.
 * A Bearer header, when present, is the only credential considered.
 */
export async function requireAuth(request: Request): Promise<Response | null> {
  const passcode = process.env.QUICKTALK_PASSCODE;
  if (!passcode) {
    console.error("[quicktalk] QUICKTALK_PASSCODE is not set; refusing all requests.");
    return unauthorized();
  }

  const bearer = readBearer(request.headers.get("authorization"));
  // A wrong Bearer token is a passcode guess, so it shares the unlock attempt limit.
  if (bearer !== null) return checkPasscode(request, bearer, passcode);

  const cookie = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  if (verifySession(cookie, process.env.QUICKTALK_SESSION_SECRET, passcode)) return null;
  return unauthorized();
}

/**
 * Spend gate for the model-backed endpoints: per-IP rate limit, then the daily token
 * budget. Fails closed: if the store cannot be reached, or the deployment has no
 * store that can enforce the limits, the request is refused.
 */
export async function requireBudget(request: Request): Promise<Response | null> {
  if (!isMock() && !limitsEnforced()) {
    console.error(
      "[quicktalk] No shared limit store on this deployment. Set the Upstash variables, or QUICKTALK_ALLOW_MEMORY_LIMITS=1 to accept per-instance limits.",
    );
    return limited("limit store not configured");
  }
  const store = getStore();
  try {
    const rate = await hitRateLimit(store, "api", clientIp(request), RATE.api.max, RATE.api.windowSeconds);
    if (!rate.ok) return limited("too many requests; slow down", rate.retryAfterSeconds);
    if (!isMock() && (await tokensRemaining(store, dailyTokenCap())) <= 0) {
      return limited("daily token budget used up; try again tomorrow");
    }
  } catch (error) {
    console.error("[quicktalk] limit store unavailable", error);
    return limited("limit store unavailable");
  }
  return null;
}

/** Read the body as text, refusing early when Content-Length already shows it is too large. */
export async function readBody(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  const text = await request.text();
  return Buffer.byteLength(text, "utf8") > maxBytes ? null : text;
}
