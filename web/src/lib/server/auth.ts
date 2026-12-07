// Passcode check and the signed session cookie.
//
// The native app sends the passcode as "Authorization: Bearer <passcode>".
// The web page posts it once to /api/unlock and gets an HttpOnly cookie back.
// Everything fails closed: if QUICKTALK_PASSCODE is unset nobody gets in, and if
// QUICKTALK_SESSION_SECRET is unset no cookie is issued or accepted.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "qt_session";
export const SESSION_TTL_SECONDS = 12 * 60 * 60;

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time passcode comparison. Both sides are hashed first so the comparison
 * always runs over 32 bytes and leaks neither content nor length.
 */
export function passcodeMatches(candidate: string, expected: string): boolean {
  if (!expected) return false;
  return timingSafeEqual(sha256(candidate), sha256(expected));
}

// The passcode is mixed into the signing key, so changing either the secret or the
// passcode invalidates every cookie already issued.
function signature(payload: string, secret: string, passcode: string): string {
  const key = createHmac("sha256", secret).update(`quicktalk-session:${passcode}`).digest();
  return createHmac("sha256", key).update(payload).digest("base64url");
}

/** Token format: v1.<expiry as unix seconds>.<HMAC-SHA256 of "v1.<expiry>", base64url>. */
export function signSession(secret: string, passcode: string, expiresAtSeconds: number): string {
  const payload = `v1.${Math.floor(expiresAtSeconds)}`;
  return `${payload}.${signature(payload, secret, passcode)}`;
}

export function verifySession(
  token: string | undefined | null,
  secret: string | undefined,
  passcode: string | undefined,
  nowSeconds: number = Date.now() / 1000,
): boolean {
  if (!token || !secret || !passcode) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const [version, expiry, mac] = parts as [string, string, string];
  if (!/^\d{1,12}$/.test(expiry)) return false;
  const expected = Buffer.from(signature(`${version}.${expiry}`, secret, passcode));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
  return Number(expiry) > nowSeconds;
}

export function sessionCookie(token: string, options: { secure: boolean; maxAgeSeconds: number }): string {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${options.maxAgeSeconds}`,
  ];
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function readBearer(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * The cookie is always Secure except over plain http to a loopback host, where some
 * browsers refuse to store Secure cookies. That exception only ever applies to a
 * server reached on localhost; any deployed origin is https and gets Secure.
 */
export function cookieShouldBeSecure(request: Request): boolean {
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || new URL(request.url).protocol.replace(":", "");
  if (proto === "https") return true;
  const host = (request.headers.get("host") ?? new URL(request.url).host).replace(/:\d+$/, "");
  return !(host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost"));
}
