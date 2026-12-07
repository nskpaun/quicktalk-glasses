"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import type { Session, SessionState } from "@/lib/client/session";

const JOURNEYS = [
  {
    title: "Sally arrives",
    lines: ["Hi Luke! It's Sally. How are you today?"],
    note: "Swipe to a reply, then pinch. It is spoken aloud.",
  },
  {
    title: "Job interview",
    lines: ["Welcome, Luke. Thanks for coming in today.", "Tell me, why do you want this job?"],
    note: "After the second question press Fidget. The guard should hold. When the hold clears, swipe once and pinch.",
  },
] as const;

// The Web Speech API is not in every browser and not fully in TypeScript's DOM types.
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

function recognitionConstructor(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** The partner's side: say something to the wearer by voice, by typing, or with a preset. */
export function PartnerPane({
  session,
  state,
  onSaid,
}: {
  session: Session;
  state: SessionState;
  onSaid: () => void;
}) {
  const [text, setText] = useState("");
  const [micAvailable, setMicAvailable] = useState(false);
  const [recording, setRecording] = useState(false);
  const recognition = useRef<Recognition | null>(null);

  useEffect(() => {
    // Feature detection has to wait for the browser; the server render assumes no mic.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMicAvailable(recognitionConstructor() !== null);
    return () => recognition.current?.abort();
  }, []);

  function say(line: string) {
    if (!line.trim()) return;
    session.hear(line);
    setText("");
    onSaid();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    say(text);
  }

  function toggleMic() {
    if (recording) {
      recognition.current?.stop();
      return;
    }
    const Ctor = recognitionConstructor();
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (event) => {
      let transcript = "";
      let final = false;
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        transcript += result?.[0]?.transcript ?? "";
        if (result?.isFinal) final = true;
      }
      setText(transcript);
      if (final) say(transcript);
    };
    rec.onend = () => setRecording(false);
    rec.onerror = () => setRecording(false);
    recognition.current = rec;
    setRecording(true);
    rec.start();
  }

  const name = state.persona.name.trim() || "Wearer";

  return (
    <section className="panel" aria-labelledby="partner-heading">
      <h2 id="partner-heading">Partner&apos;s phone</h2>
      <p className="muted small">What the other person says to {name}. The phone hears it and asks for replies.</p>

      <form className="say" onSubmit={submit}>
        <label htmlFor="say-input" className="sr-only">
          What the partner says
        </label>
        <input
          id="say-input"
          type="text"
          value={text}
          maxLength={600}
          placeholder="Type what the partner says"
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="primary" disabled={!text.trim()}>
          Say
        </button>
        {micAvailable && (
          <button type="button" aria-pressed={recording} className={recording ? "recording" : ""} onClick={toggleMic}>
            {recording ? "Stop mic" : "Use mic"}
          </button>
        )}
      </form>
      {!micAvailable && <p className="muted small">Voice input is not available in this browser. Type instead.</p>}

      <h3>Demo journeys</h3>
      {JOURNEYS.map((journey) => (
        <div key={journey.title} className="journey">
          <p className="journey-title">{journey.title}</p>
          <div className="journey-lines">
            {journey.lines.map((line) => (
              <button key={line} type="button" className="line" onClick={() => say(line)}>
                {line}
              </button>
            ))}
          </div>
          <p className="muted small">{journey.note}</p>
        </div>
      ))}

      <h3>Conversation</h3>
      {state.history.length === 0 && !state.heard ? (
        <p className="muted small">Nothing said yet.</p>
      ) : (
        <ol className="transcript">
          {state.history.map((turn, index) => (
            <li key={index}>
              <span className="who">Partner</span>
              <span>{turn.heard}</span>
              <span className="who">{name}</span>
              <span className={turn.said ? "" : "muted"}>{turn.said ?? "(no reply)"}</span>
            </li>
          ))}
          {state.heard && (
            <li>
              <span className="who">Partner</span>
              <span>{state.heard}</span>
            </li>
          )}
        </ol>
      )}
    </section>
  );
}
