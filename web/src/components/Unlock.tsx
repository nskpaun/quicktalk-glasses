"use client";

import { useState, type FormEvent } from "react";

import { unlock } from "@/lib/client/api";

const MESSAGES = {
  wrong: "That passcode is not right.",
  limited: "Too many attempts. Wait a few minutes and try again.",
  error: "Could not reach the server. Try again.",
} as const;

export function Unlock({ onUnlocked }: { onUnlocked: () => void }) {
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<keyof typeof MESSAGES | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!passcode || busy) return;
    setBusy(true);
    setProblem(null);
    const result = await unlock(passcode);
    setBusy(false);
    if (result === "ok") onUnlocked();
    else setProblem(result);
  }

  return (
    <main className="unlock">
      <form className="unlock-card" onSubmit={submit}>
        <h1>QuickTalk Glasses</h1>
        <p className="muted">Prototype. Enter the passcode to continue.</p>
        <p className="muted">
          No passcode? <a href="/quicktalk-demo.mp4">Watch the demo video</a> (1.5 minutes).
        </p>
        <label htmlFor="passcode">Passcode</label>
        <input
          id="passcode"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={passcode}
          maxLength={200}
          onChange={(event) => setPasscode(event.target.value)}
          aria-describedby={problem ? "unlock-problem" : undefined}
          aria-invalid={problem === "wrong"}
        />
        <button type="submit" className="primary" disabled={!passcode || busy}>
          {busy ? "Checking" : "Unlock"}
        </button>
        <p id="unlock-problem" className="problem" role="alert">
          {problem ? MESSAGES[problem] : ""}
        </p>
      </form>
    </main>
  );
}
