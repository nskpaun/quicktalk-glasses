"use client";

import { useEffect, useRef, useState } from "react";

import type { Session, SessionState } from "@/lib/client/session";

// The Web Speech API is not in every browser and not fully in TypeScript's DOM types.
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
      }) => void)
    | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  start(): void;
  abort(): void;
};

function recognitionConstructor(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

type Mic = "starting" | "on" | "blocked" | "unavailable";

/**
 * The phone's ear. It opens the microphone as soon as the page is unlocked and keeps it open.
 * A finished sentence is passed on only while the conversation is waiting for the partner,
 * so the wearer's choosing is not interrupted and the page does not hear its own voice.
 */
export function Listener({ session, state }: { session: Session; state: SessionState }) {
  const [mic, setMic] = useState<Mic>("starting");
  const [interim, setInterim] = useState("");
  const phase = useRef(state.phase);

  useEffect(() => {
    phase.current = state.phase;
  }, [state.phase]);

  useEffect(() => {
    const Ctor = recognitionConstructor();
    if (!Ctor) {
      // Feature detection has to wait for the browser.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMic("unavailable");
      return;
    }
    let stopped = false;
    let blocked = false;
    let restart: ReturnType<typeof setTimeout> | undefined;
    let current: Recognition | null = null;

    const open = () => {
      if (stopped || blocked) return;
      const rec = new Ctor();
      rec.lang = "en-US";
      rec.interimResults = true;
      rec.continuous = true;
      rec.onresult = (event) => {
        setMic("on");
        const waiting = phase.current === "listening";
        let heardSoFar = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const transcript = result?.[0]?.transcript?.trim() ?? "";
          if (!transcript) continue;
          if (result?.isFinal) {
            if (waiting) session.hear(transcript);
            heardSoFar = "";
          } else {
            heardSoFar += `${transcript} `;
          }
        }
        setInterim(waiting ? heardSoFar.trim() : "");
      };
      rec.onerror = (event) => {
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          blocked = true;
          setMic("blocked");
        }
      };
      // Browsers end a recognition run after a pause or a time limit; open the next one.
      rec.onend = () => {
        setInterim("");
        if (!stopped && !blocked) restart = setTimeout(open, 300);
      };
      current = rec;
      try {
        rec.start();
        setMic((value) => (value === "blocked" ? value : "on"));
      } catch {
        restart = setTimeout(open, 1000);
      }
    };

    open();
    return () => {
      stopped = true;
      clearTimeout(restart);
      current?.abort();
    };
  }, [session]);

  let text: string;
  if (mic === "unavailable") text = "Voice input is not available in this browser. Try Chrome or Safari.";
  else if (mic === "blocked") text = "The microphone is blocked. Allow it for this site, then reload.";
  else if (state.phase !== "listening") text = state.heard ? `Heard: “${state.heard}”` : "";
  else if (interim) text = interim;
  else text = `Listening. Say something to ${state.persona.name.trim() || "the wearer"}.`;

  const problem = mic === "unavailable" || mic === "blocked";
  return (
    <p className={`listener ${problem ? "problem" : "muted"}`} role={problem ? "alert" : undefined}>
      {!problem && state.phase === "listening" && <span className="listener-dot" aria-hidden="true" />}
      {text}
    </p>
  );
}
