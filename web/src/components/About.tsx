"use client";

import { useState } from "react";

/** A short explanation of the scene. It folds away to a narrow strip. */
export function About() {
  const [open, setOpen] = useState(true);
  return (
    <aside className={`about panel${open ? "" : " about-closed"}`} aria-label="About this prototype">
      <button type="button" className="about-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? "‹" : "›"}</span>
        <span className={open ? "sr-only" : "about-toggle-label"}>{open ? "Hide the description" : "About"}</span>
      </button>
      {open && (
        <div className="about-body">
          <h2>You are Luke</h2>
          <p>
            Luke is 35 and lives with his Mom and Dad. He has Down syndrome and autism, and he doesn&apos;t speak. He
            understands what people say to him and has plenty to say back, but the words don&apos;t come out. When he
            gets overstimulated, he also loses control of his hands for a while. These are his glasses.
          </p>
          <h2>Try it</h2>
          <p>Press Start. When replies appear, use the arrow keys to choose one and Enter to say it.</p>
          <h2>When your hand fidgets</h2>
          <p>
            Now and then your hand moves on its own. If that picks a reply, QuickTalk holds it and says nothing.
          </p>
          <h2>Demo video</h2>
          <p>
            <a href="/quicktalk-demo.mp4" target="_blank" rel="noreferrer">
              Watch the demo video
            </a>{" "}
            (1.5 minutes).
          </p>
        </div>
      )}
    </aside>
  );
}
