import { describe, expect, it } from "vitest";

import {
  cookieShouldBeSecure,
  passcodeMatches,
  readBearer,
  readCookie,
  SESSION_COOKIE,
  sessionCookie,
  signSession,
  verifySession,
} from "@/lib/server/auth";

const SECRET = "test-secret-not-a-real-one";
const PASSCODE = "open-sesame";
const NOW = 1_800_000_000;

describe("passcodeMatches", () => {
  it("accepts only the exact passcode", () => {
    expect(passcodeMatches(PASSCODE, PASSCODE)).toBe(true);
    expect(passcodeMatches("open-sesame ", PASSCODE)).toBe(false);
    expect(passcodeMatches("Open-Sesame", PASSCODE)).toBe(false);
    expect(passcodeMatches("", PASSCODE)).toBe(false);
    expect(passcodeMatches("x".repeat(500), PASSCODE)).toBe(false);
  });

  it("fails closed when no passcode is configured", () => {
    expect(passcodeMatches("", "")).toBe(false);
    expect(passcodeMatches("anything", "")).toBe(false);
  });
});

describe("session token", () => {
  const token = signSession(SECRET, PASSCODE, NOW + 3600);

  it("verifies a fresh token", () => {
    expect(verifySession(token, SECRET, PASSCODE, NOW)).toBe(true);
  });

  it("rejects an expired token", () => {
    expect(verifySession(token, SECRET, PASSCODE, NOW + 3600)).toBe(false);
    expect(verifySession(token, SECRET, PASSCODE, NOW + 99999)).toBe(false);
  });

  it("rejects a token whose expiry was changed", () => {
    const [version, , mac] = token.split(".");
    expect(verifySession(`${version}.${NOW + 999999}.${mac}`, SECRET, PASSCODE, NOW)).toBe(false);
  });

  it("rejects a token with a changed or missing signature", () => {
    const flipped = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    expect(verifySession(flipped, SECRET, PASSCODE, NOW)).toBe(false);
    expect(verifySession(token.split(".").slice(0, 2).join("."), SECRET, PASSCODE, NOW)).toBe(false);
    expect(verifySession(`${token}.extra`, SECRET, PASSCODE, NOW)).toBe(false);
  });

  it("rejects a token signed with another secret or another passcode", () => {
    expect(verifySession(token, "other-secret", PASSCODE, NOW)).toBe(false);
    expect(verifySession(token, SECRET, "other-passcode", NOW)).toBe(false);
  });

  it("fails closed on missing inputs", () => {
    expect(verifySession(undefined, SECRET, PASSCODE, NOW)).toBe(false);
    expect(verifySession("", SECRET, PASSCODE, NOW)).toBe(false);
    expect(verifySession(token, undefined, PASSCODE, NOW)).toBe(false);
    expect(verifySession(token, "", PASSCODE, NOW)).toBe(false);
    expect(verifySession(token, SECRET, undefined, NOW)).toBe(false);
    expect(verifySession("garbage", SECRET, PASSCODE, NOW)).toBe(false);
    expect(verifySession("v2.9999999999.abc", SECRET, PASSCODE, NOW)).toBe(false);
  });
});

describe("cookie helpers", () => {
  it("builds an HttpOnly, SameSite=Lax cookie with an expiry, Secure when asked", () => {
    const cookie = sessionCookie("tok", { secure: true, maxAgeSeconds: 60 });
    expect(cookie).toContain(`${SESSION_COOKIE}=tok`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=60");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Secure");
    expect(sessionCookie("tok", { secure: false, maxAgeSeconds: 60 })).not.toContain("Secure");
  });

  it("marks the cookie Secure everywhere except plain http on a loopback host", () => {
    const request = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });
    expect(cookieShouldBeSecure(request("https://quicktalk.example.com/api/unlock"))).toBe(true);
    expect(cookieShouldBeSecure(request("http://quicktalk.example.com/api/unlock"))).toBe(true);
    expect(
      cookieShouldBeSecure(request("http://internal/api/unlock", { "x-forwarded-proto": "https", host: "quicktalk.example.com" })),
    ).toBe(true);
    expect(cookieShouldBeSecure(request("http://localhost:3000/api/unlock"))).toBe(false);
    expect(cookieShouldBeSecure(request("http://127.0.0.1:3000/api/unlock"))).toBe(false);
  });

  it("reads one cookie out of a header", () => {
    expect(readCookie(`a=1; ${SESSION_COOKIE}=v1.2.abc; b=2`, SESSION_COOKIE)).toBe("v1.2.abc");
    expect(readCookie("a=1; b=2", SESSION_COOKIE)).toBeNull();
    expect(readCookie(null, SESSION_COOKIE)).toBeNull();
  });

  it("reads a bearer token", () => {
    expect(readBearer("Bearer abc123")).toBe("abc123");
    expect(readBearer("bearer abc123")).toBe("abc123");
    expect(readBearer("Basic abc123")).toBeNull();
    expect(readBearer("Bearer ")).toBeNull();
    expect(readBearer(null)).toBeNull();
  });
});
