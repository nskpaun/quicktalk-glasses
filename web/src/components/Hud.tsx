"use client";

import type { CSSProperties } from "react";

import { HOLD_CALM_MS, type SessionState } from "@/lib/client/session";
import { SLOT_DIRECTIONS } from "@/lib/types";

const ARROWS = { up: "↑", right: "→", down: "↓", left: "←" } as const;

export function statusLabel(state: SessionState): string {
  switch (state.phase) {
    case "listening":
      return "Listening";
    case "finding":
      return "Finding replies";
    case "choosing":
      return state.streaming ? "Finding replies" : "Choose a reply";
    case "checking":
      return "Checking";
    case "hold":
      return "Hold";
    case "speaking":
      return "Speaking";
  }
}

/** The simulated glasses display: a dark, single-eye heads-up view. */
export function Hud({ state }: { state: SessionState }) {
  const { phase, replies, highlighted, streaming, heard, speaking } = state;
  const showSlots = phase === "finding" || phase === "choosing" || phase === "checking" || phase === "hold";

  return (
    <section className={`hud hud-${phase}`} aria-label="Glasses display">
      <div className="hud-top">
        <span className="hud-dot" aria-hidden="true" />
        <span className="hud-status">{statusLabel(state)}</span>
      </div>

      <div className="hud-body">
        {showSlots && (
          <ul className="hud-slots" aria-label="Reply options">
            {SLOT_DIRECTIONS.map((direction, index) => {
              const reply = replies[index];
              const active = highlighted === index;
              return (
                <li
                  key={direction}
                  className={`slot slot-${direction}${active ? " slot-active" : ""}${reply ? "" : " slot-empty"}`}
                  aria-current={active ? "true" : undefined}
                >
                  <span className="slot-arrow" aria-hidden="true">
                    {ARROWS[direction]}
                  </span>
                  {reply ? (
                    <>
                      <span className="slot-emoji" aria-hidden="true">
                        {reply.emoji}
                      </span>
                      <span className="slot-text">
                        <span className="sr-only">Swipe {direction}: </span>
                        {reply.text}
                      </span>
                    </>
                  ) : (
                    streaming && <span className="slot-pending" aria-hidden="true" />
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {phase === "listening" && (
          <div className="hud-center">
            <span className="hud-ring" aria-hidden="true" />
            <p className="hud-hint">Waiting for someone to speak</p>
          </div>
        )}

        {phase === "hold" && (
          <div className="hud-center">
            <p className="hud-big">Holding</p>
            <p className="hud-hint">Nothing was said. Take your time.</p>
            {/* Keyed on holdTick so the bar restarts whenever new input arrives. */}
            <span
              key={state.holdTick}
              className="hud-wait"
              style={{ "--hold-ms": `${HOLD_CALM_MS}ms` } as CSSProperties}
              aria-hidden="true"
            />
          </div>
        )}

        {phase === "speaking" && speaking && (
          <div className="hud-center">
            <span className="hud-speaking-emoji" aria-hidden="true">
              {speaking.emoji}
            </span>
            <p className="hud-big">{speaking.text}</p>
          </div>
        )}
      </div>

      <p className="hud-heard">{heard ? `“${heard}”` : " "}</p>
    </section>
  );
}
