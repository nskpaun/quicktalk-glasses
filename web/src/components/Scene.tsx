"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { Session, SessionState } from "@/lib/client/session";

type Line = { speaker: string; text: string; pitch: number };

/** The scripted partner lines. The replies and the intent guard are not scripted. */
const SCRIPT: Line[] = [
  { speaker: "Sally", pitch: 1.25, text: "Hi Luke! It's Sally. How are you today?" },
  { speaker: "Sally", pitch: 1.25, text: "What did you do this weekend?" },
  { speaker: "Sally", pitch: 1.25, text: "I heard you have a job interview coming up. How do you feel about it?" },
  { speaker: "Interviewer", pitch: 0.8, text: "Welcome, Luke. Thanks for coming in today." },
  { speaker: "Interviewer", pitch: 0.8, text: "Tell me, why do you want this job?" },
  { speaker: "Interviewer", pitch: 0.8, text: "What would you do if a customer was upset?" },
];

/** Fidgets arrive at random with this mean gap. `?fidget=10` in the address changes it (seconds). */
const DEFAULT_FIDGET_MEAN_MS = 30_000;

function fidgetMeanMs(): number {
  if (typeof window === "undefined") return DEFAULT_FIDGET_MEAN_MS;
  const seconds = Number(new URLSearchParams(window.location.search).get("fidget"));
  return Number.isFinite(seconds) && seconds >= 2 ? seconds * 1000 : DEFAULT_FIDGET_MEAN_MS;
}

type Stage = "idle" | "partner" | "wearer" | "ended";

/**
 * Runs the scene from the wearer's side: the partner speaks a line aloud, the wearer
 * answers on the glasses, and the next line follows. While replies are on the glasses,
 * a fidget can start on its own at any moment.
 */
export function Scene({ session, state }: { session: Session; state: SessionState }) {
  const [stage, setStage] = useState<Stage>("idle");
  const [index, setIndex] = useState(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const previousPhase = useRef(state.phase);

  const later = useCallback((fn: () => void, ms: number) => {
    timers.current.push(setTimeout(fn, ms));
  }, []);

  const clearTimers = useCallback(() => {
    for (const timer of timers.current) clearTimeout(timer);
    timers.current = [];
  }, []);

  const partnerSays = useCallback(
    (lineIndex: number) => {
      const line = SCRIPT[lineIndex];
      if (!line) {
        setStage("ended");
        return;
      }
      setIndex(lineIndex);
      setStage("partner");
      let done = false;
      const heard = () => {
        if (done) return;
        done = true;
        setStage("wearer");
        session.hear(line.text);
      };
      const synth = window.speechSynthesis;
      if (synth && typeof SpeechSynthesisUtterance !== "undefined") {
        const utterance = new SpeechSynthesisUtterance(line.text);
        utterance.pitch = line.pitch;
        utterance.onend = heard;
        utterance.onerror = heard;
        synth.cancel();
        synth.speak(utterance);
        // Some browsers never fire onend (no voices, tab muted). Do not get stuck.
        later(heard, 2500 + line.text.length * 90);
      } else {
        later(heard, 1500);
      }
    },
    [session, later],
  );

  // When the wearer's reply has been spoken, the partner says the next line.
  useEffect(() => {
    const was = previousPhase.current;
    previousPhase.current = state.phase;
    if (stage === "wearer" && was === "speaking" && state.phase === "listening") {
      later(() => partnerSays(index + 1), 900);
    }
  }, [state.phase, stage, index, partnerSays, later]);

  // Fidgets: memoryless, so the wait is drawn fresh each time choosing resumes.
  useEffect(() => {
    if (stage !== "wearer" || state.phase !== "choosing" || state.fidgeting) return;
    const wait = -Math.log(1 - Math.random()) * fidgetMeanMs();
    const timer = setTimeout(() => session.fidget(), wait);
    return () => clearTimeout(timer);
  }, [stage, state.phase, state.fidgeting, session]);

  useEffect(() => clearTimers, [clearTimers]);

  const start = () => {
    clearTimers();
    session.reset();
    partnerSays(0);
  };

  const line = SCRIPT[index];
  return (
    <div className="scene">
      {stage === "idle" && (
        <button type="button" className="primary scene-start" onClick={start}>
          Start
        </button>
      )}
      {stage === "partner" && line && (
        <p className="scene-line">
          <span className="who">{line.speaker}</span> is speaking
        </p>
      )}
      {stage === "wearer" && line && state.fidgeting && <p className="scene-line scene-fidget">Your hand is fidgeting</p>}
      {stage === "wearer" && line && !state.fidgeting && (
        <p className="scene-line muted">
          <span className="who">{line.speaker}</span> is waiting for your reply
        </p>
      )}
      {stage === "ended" && (
        <>
          <p className="scene-line muted">End of the scene.</p>
          <button type="button" className="scene-start" onClick={start}>
            Start again
          </button>
        </>
      )}
    </div>
  );
}
