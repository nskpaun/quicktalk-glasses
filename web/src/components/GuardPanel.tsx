"use client";

import type { GuardRecord } from "@/lib/client/session";
import { SETTLE_MS, WINDOW_MS } from "@/lib/guard";
import type { GestureEvent } from "@/lib/types";

const SOURCES: Record<string, string> = {
  precheck: "Decided by the quick rule check. No model call was needed.",
  model: "Decided by Claude from the gestures and the conversation.",
  fallback: "Claude was not available. Decided by the fallback rule.",
  mock: "Mock mode. Decided by the rule check, no model call.",
  offline: "The server could not be reached. Decided by the same rule in the browser.",
};

const ARROWS: Record<string, string> = { up: "↑", right: "→", down: "↓", left: "←", cw: "↻", ccw: "↺" };

const WIDTH = 260;
const PAD = 12;
const ROWS = { swipe: 14, pinch: 30, other: 46 } as const;

/** The timeline runs a little past the confirming pinch, to show input in the settle window after it. */
const TAIL_MS = SETTLE_MS + 150;

/**
 * How many milliseconds before the confirming pinch the timeline shows.
 * A burst lasts about a second, so the view zooms to the input that is there
 * (at least two seconds, at most the full six) instead of squeezing it into a corner.
 */
function spanFor(events: GestureEvent[]): number {
  const earliest = Math.min(0, ...events.map((e) => e.t));
  return Math.min(WINDOW_MS, Math.max(2000, Math.ceil((-earliest + 250) / 1000) * 1000));
}

function describe(event: GestureEvent): string {
  const what = event.direction ? `${event.type} ${event.direction}` : event.type;
  return `${event.t > 0 ? "+" : ""}${(event.t / 1000).toFixed(2)} s  ${what}`;
}

function Timeline({ events }: { events: GestureEvent[] }) {
  const span = spanFor(events);
  const x = (t: number) => PAD + ((Math.max(-span, Math.min(TAIL_MS, t)) + span) / (span + TAIL_MS)) * (WIDTH - 2 * PAD);
  const seconds = Array.from({ length: span / 1000 + 1 }, (_, i) => -span / 1000 + i);

  const swipes = events.filter((e) => e.type === "swipe").length;
  const pinches = events.filter((e) => e.type === "pinch").length;
  const after = events.filter((e) => e.t > 0).length;
  // The trace is built relative to the confirming pinch, so that pinch is the one at t=0.
  const confirmIndex = events.findIndex((e) => e.type === "pinch" && e.t === 0);
  const label = `${events.length} inputs around the pinch, from ${span / 1000} seconds before it: ${swipes} swipes, ${pinches} pinches, ${events.length - swipes - pinches} other. ${after} came after the pinch.`;

  return (
    <svg className="timeline" viewBox={`0 0 ${WIDTH} 68`} role="img" aria-label={label}>
      {seconds.map((second) => (
        <g key={second}>
          <line x1={x(second * 1000)} y1={4} x2={x(second * 1000)} y2={54} className="tick" />
          <text x={x(second * 1000)} y={65} className="tick-label" textAnchor="middle">
            {second === 0 ? "pinch" : `${second}s`}
          </text>
        </g>
      ))}
      {events.map((event, index) => {
        const isConfirm = index === confirmIndex;
        if (event.type === "pinch") {
          return (
            <circle key={index} cx={x(event.t)} cy={ROWS.pinch} r={isConfirm ? 5 : 3.5} className={isConfirm ? "mark-confirm" : "mark-pinch"} />
          );
        }
        const row = event.type === "swipe" ? ROWS.swipe : ROWS.other;
        const glyph = event.type === "back" ? "\u00D7" : (ARROWS[event.direction ?? ""] ?? "\u00B7");
        return (
          <text key={index} x={x(event.t)} y={row + 5} textAnchor="middle" className={`mark mark-${event.type}`}>
            {glyph}
          </text>
        );
      })}
    </svg>
  );
}

/** Caregiver-facing view of the guard's last decision and the input it was based on. */
export function GuardPanel({ guard }: { guard: GuardRecord | null }) {
  return (
    <section className="panel guard" aria-labelledby="guard-heading">
      <h2 id="guard-heading">What the guard saw</h2>
      {!guard ? (
        <p className="muted small">
          Each pinch is checked before anything is spoken. The decision appears here.
        </p>
      ) : (
        <>
          <div className={`verdict verdict-${guard.decision.decision}`} aria-live="polite">
            <p className="verdict-word">{guard.decision.decision === "speak" ? "Speak" : "Hold"}</p>
            <p className="verdict-reason">{guard.decision.reason}</p>
          </div>

          <Timeline events={guard.events} />
          <details>
            <summary>
              {Math.round(guard.decision.confidence * 100)}% confident, {guard.events.length} inputs
            </summary>
            <p className="muted small">
              Picked: <span aria-hidden="true">{guard.reply.emoji}</span> {guard.reply.text}
            </p>
            <p className="muted small">{SOURCES[guard.source ?? ""] ?? "Decision source not reported."}</p>
            <p className="muted small">Top row: swipes. Middle: pinches. Bottom: back and other input.</p>
            <ol className="events">
              {guard.events.map((event, index) => (
                <li key={index}>{describe(event)}</li>
              ))}
            </ol>
          </details>
        </>
      )}
    </section>
  );
}
