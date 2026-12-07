"use client";

import type { Session, SessionState } from "@/lib/client/session";

/** On-screen stand-in for the wrist band: a d-pad for swipes, pinch in the middle. */
export function Controls({ session, state }: { session: Session; state: SessionState }) {
  const canFidget =
    !state.fidgeting && (state.phase === "choosing" || state.phase === "finding") && state.replies.some(Boolean);
  const canMore = state.phase === "choosing" && !state.streaming;

  return (
    <section className="controls" aria-label="Wearer input">
      <div className="dpad" role="group" aria-label="Swipe and pinch">
        <button type="button" className="dpad-up" aria-label="Swipe up" onClick={() => session.gesture("swipe", "up")}>
          {"↑"}
        </button>
        <button type="button" className="dpad-left" aria-label="Swipe left" onClick={() => session.gesture("swipe", "left")}>
          {"←"}
        </button>
        <button type="button" className="dpad-pinch" onClick={() => session.gesture("pinch")}>
          Pinch
        </button>
        <button type="button" className="dpad-right" aria-label="Swipe right" onClick={() => session.gesture("swipe", "right")}>
          {"→"}
        </button>
        <button type="button" className="dpad-down" aria-label="Swipe down" onClick={() => session.gesture("swipe", "down")}>
          {"↓"}
        </button>
      </div>

      <div className="control-buttons">
        <button type="button" onClick={() => session.gesture("back")}>
          Back
        </button>
        <button type="button" disabled={!canMore} onClick={() => session.gesture("turn", "cw")}>
          More replies
        </button>
        <button type="button" className="fidget" disabled={!canFidget} onClick={() => session.fidget()}>
          {state.fidgeting ? "Fidgeting" : "Fidget"}
        </button>
      </div>

      <p className="muted small keys">
        Keys: arrows swipe, Enter or Space pinch, Esc back, M more replies, F fidget.
        Fidget sends a burst of erratic input with pinches in it.
      </p>
    </section>
  );
}
