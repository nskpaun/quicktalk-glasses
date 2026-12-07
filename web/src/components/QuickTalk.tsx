"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { lock } from "@/lib/client/api";
import { Session } from "@/lib/client/session";

import { Controls } from "./Controls";
import { GuardPanel } from "./GuardPanel";
import { Hud, statusLabel } from "./Hud";
import { PartnerPane } from "./PartnerPane";
import { PersonaEditor } from "./PersonaEditor";
import { Unlock } from "./Unlock";

const SWIPE_KEYS: Record<string, "up" | "right" | "down" | "left"> = {
  ArrowUp: "up",
  ArrowRight: "right",
  ArrowDown: "down",
  ArrowLeft: "left",
};

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

export function QuickTalk({ initialUnlocked }: { initialUnlocked: boolean }) {
  const [session] = useState(() => new Session());
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [unlocked, setUnlocked] = useState(initialUnlocked);
  const wearer = useRef<HTMLDivElement>(null);
  const show = unlocked && !state.locked;

  useEffect(() => {
    session.loadPersona();
    return () => session.dispose();
  }, [session]);

  // Keyboard is the main input: arrows swipe, Enter/Space pinch, Escape goes back.
  useEffect(() => {
    if (!show) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      const onButton = event.target instanceof HTMLElement && ["BUTTON", "SUMMARY", "A"].includes(event.target.tagName);
      const swipe = SWIPE_KEYS[event.key];
      if (swipe) {
        session.gesture("swipe", swipe);
      } else if (event.key === "Enter" || event.key === " ") {
        // On a focused button these keys press that button, as usual.
        if (onButton) return;
        session.gesture("pinch");
      } else if (event.key === "Escape") {
        session.gesture("back");
      } else if (event.key === "m" || event.key === "M") {
        session.gesture("turn", "cw");
      } else if (event.key === "f" || event.key === "F") {
        session.fidget();
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session, show]);

  // After the partner speaks, move focus to the wearer's side so keys go to the glasses.
  const focusWearer = useCallback(() => wearer.current?.focus(), []);

  if (!show) {
    return (
      <Unlock
        onUnlocked={() => {
          session.unlocked();
          setUnlocked(true);
        }}
      />
    );
  }

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <h1>QuickTalk Glasses</h1>
          <p className="muted small">Prototype. The partner speaks, the wearer picks a reply, the phone says it.</p>
        </div>
        <button
          type="button"
          onClick={async () => {
            await lock();
            setUnlocked(false);
          }}
        >
          Lock
        </button>
      </header>

      <main className="layout">
        <div className="col col-partner">
          <PartnerPane session={session} state={state} onSaid={focusWearer} />
          <PersonaEditor session={session} state={state} />
        </div>

        <div className="col col-wearer" ref={wearer} tabIndex={-1} aria-label="Wearer: glasses display and input">
          <Hud state={state} />
          {state.error && (
            <p className="problem banner" role="alert">
              {state.error}{" "}
              <button type="button" className="link" onClick={() => session.dismissError()}>
                Dismiss
              </button>
            </p>
          )}
          <Controls session={session} state={state} />
        </div>

        <div className="col col-guard">
          <GuardPanel guard={state.guard} />
        </div>
      </main>

      {/* Announces state changes to screen readers. */}
      <p className="sr-only" role="status" aria-live="polite">
        {state.phase === "speaking" && state.speaking ? `Speaking: ${state.speaking.text}` : statusLabel(state)}
      </p>
    </div>
  );
}
