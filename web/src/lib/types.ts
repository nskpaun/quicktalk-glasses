// Shapes shared by the server routes and the web client. They mirror the API contract.

export type Persona = { name: string; about: string };

/** One exchange: what the partner said, and what the wearer said back (null if nothing). */
export type Turn = { heard: string; said: string | null };

export type Reply = { emoji: string; text: string };

/** Reply slot index. 0 = up, 1 = right, 2 = down, 3 = left. */
export const SLOT_DIRECTIONS = ["up", "right", "down", "left"] as const;
export type SwipeDirection = (typeof SLOT_DIRECTIONS)[number];

export type GestureType = "swipe" | "turn" | "pinch" | "back";
export type GestureDirection = SwipeDirection | "cw" | "ccw";

/** `t` is milliseconds relative to the confirming pinch. Negative means before it. */
export type GestureEvent = {
  t: number;
  type: GestureType;
  direction: GestureDirection | null;
};

export type Decision = {
  decision: "speak" | "hold";
  confidence: number;
  reason: string;
};

export type RepliesRequest = {
  heard: string;
  persona: Persona;
  history: Turn[];
  avoid?: string[];
};

export type IntentRequest = {
  heard: string;
  replies: (Reply | null)[];
  highlighted: number;
  events: GestureEvent[];
  history: Turn[];
};

/** Where an intent decision came from. Sent in the X-QuickTalk-Guard-Source response header. */
export type GuardSource = "precheck" | "model" | "fallback" | "mock";
