import { z } from "zod";

import { cookieShouldBeSecure, SESSION_TTL_SECONDS, sessionCookie, signSession } from "@/lib/server/auth";
import { checkPasscode, json, readBody, unauthorized } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ passcode: z.string().min(1).max(200) });

/** Exchange the passcode for a signed session cookie. */
export async function POST(request: Request): Promise<Response> {
  const passcode = process.env.QUICKTALK_PASSCODE;
  const secret = process.env.QUICKTALK_SESSION_SECRET;
  if (!passcode || !secret) {
    // Fail closed: without both values no session can be issued.
    console.error("[quicktalk] QUICKTALK_PASSCODE or QUICKTALK_SESSION_SECRET is not set; unlock refused.");
    return unauthorized();
  }

  const raw = await readBody(request, 1024);
  let candidate: string | null = null;
  if (raw !== null) {
    try {
      const parsed = bodySchema.safeParse(JSON.parse(raw));
      if (parsed.success) candidate = parsed.data.passcode;
    } catch {
      // Not JSON: counted and refused like any other wrong attempt.
    }
  }

  const denied = await checkPasscode(request, candidate, passcode);
  if (denied) return denied;

  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const cookie = sessionCookie(signSession(secret, passcode, expiresAt), {
    secure: cookieShouldBeSecure(request),
    maxAgeSeconds: SESSION_TTL_SECONDS,
  });
  return json({ ok: true }, 200, { "Set-Cookie": cookie });
}

/** Lock again: clear the session cookie. */
export async function DELETE(request: Request): Promise<Response> {
  const cookie = sessionCookie("", { secure: cookieShouldBeSecure(request), maxAgeSeconds: 0 });
  return json({ ok: true }, 200, { "Set-Cookie": cookie });
}
