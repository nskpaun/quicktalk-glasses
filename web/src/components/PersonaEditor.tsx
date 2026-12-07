"use client";

import { DEFAULT_PERSONA, type Session, type SessionState } from "@/lib/client/session";

/** Who the wearer is. Sent with every replies request so the options sound like them. */
export function PersonaEditor({ session, state }: { session: Session; state: SessionState }) {
  const { persona } = state;
  return (
    <details className="panel persona">
      <summary>
        <h2>Who is wearing the glasses</h2>
        <span className="muted small">{persona.name.trim() || "Not set"}</span>
      </summary>
      <label htmlFor="persona-name">Name</label>
      <input
        id="persona-name"
        type="text"
        value={persona.name}
        maxLength={60}
        autoComplete="off"
        onChange={(event) => session.setPersona({ ...persona, name: event.target.value })}
      />
      <label htmlFor="persona-about">About them</label>
      <textarea
        id="persona-about"
        rows={6}
        value={persona.about}
        maxLength={1500}
        aria-describedby="persona-help"
        onChange={(event) => session.setPersona({ ...persona, about: event.target.value })}
      />
      <p id="persona-help" className="muted small">
        Replies only use what is written here and what has been said. Add how they talk, what they like, and who is
        in their life. Saved in this browser.
      </p>
      <button type="button" onClick={() => session.setPersona(DEFAULT_PERSONA)}>
        Reset to Luke
      </button>
    </details>
  );
}
