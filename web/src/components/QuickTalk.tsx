"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { lock } from "@/lib/client/api";
import { Session } from "@/lib/client/session";

import { About } from "./About";
import { Controls } from "./Controls";
import { GlassesView } from "./GlassesView";
import { GuardPanel } from "./GuardPanel";
import { Hud, statusLabel } from "./Hud";
import { SceneBar, useScene } from "./Scene";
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
  const show = unlocked && !state.locked;
  const scene = useScene(session, state);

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
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session, show]);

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
          <p className="muted small">Prototype. You are Luke. Someone speaks to you, you pick a reply on the glasses, and it is said aloud.</p>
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
        <About />
        <div className="col col-wearer" aria-label="Wearer: glasses display and input">
          <GlassesView partner={scene.speaker} present={scene.stage !== "idle"} talking={scene.stage === "partner"}>
            <Hud state={state} />
          </GlassesView>
          <SceneBar scene={scene} state={state} />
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
