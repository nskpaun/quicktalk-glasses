"use client";

import { useEffect, useState } from "react";

import type { Session, SessionState } from "@/lib/client/session";

const FLASH_MS = 170;

/** On-screen stand-in for the wrist band: a d-pad for swipes, pinch in the middle. */
export function Controls({ session, state }: { session: Session; state: SessionState }) {
  const canMore = state.phase === "choosing" && !state.streaming;

  // Every gesture lights its button briefly, whether it came from the wearer or from a fidget.
  const last = state.lastGesture;
  const [lit, setLit] = useState<string | null>(null);
  useEffect(() => {
    if (!last) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLit(last.type === "swipe" ? (last.direction ?? null) : last.type);
    const timer = setTimeout(() => setLit(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [last]);
  const cls = (base: string, key: string) => `${base}${lit === key ? " lit" : ""}`;

  return (
    <section className={`controls${state.fidgeting ? " controls-fidgeting" : ""}`} aria-label="Wearer input">
      <div className="dpad" role="group" aria-label="Swipe and pinch">
        <button type="button" className={cls("dpad-up", "up")} aria-label="Swipe up" onClick={() => session.gesture("swipe", "up")}>
          {"↑"}
        </button>
        <button type="button" className={cls("dpad-left", "left")} aria-label="Swipe left" onClick={() => session.gesture("swipe", "left")}>
          {"←"}
        </button>
        <button type="button" className={cls("dpad-pinch", "pinch")} onClick={() => session.gesture("pinch")}>
          Pinch
        </button>
        <button type="button" className={cls("dpad-right", "right")} aria-label="Swipe right" onClick={() => session.gesture("swipe", "right")}>
          {"→"}
        </button>
        <button type="button" className={cls("dpad-down", "down")} aria-label="Swipe down" onClick={() => session.gesture("swipe", "down")}>
          {"↓"}
        </button>
      </div>

      <div className="control-buttons">
        <button type="button" className={cls("", "back")} onClick={() => session.gesture("back")}>
          Back
        </button>
        <button type="button" disabled={!canMore} onClick={() => session.gesture("turn", "cw")}>
          More replies
        </button>
      </div>

      <p className="muted small keys">Keys: arrows swipe, Enter or Space pinch, Esc back, M more replies.</p>
    </section>
  );
}
