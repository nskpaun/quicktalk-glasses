// Mock mode (QUICKTALK_MOCK=1): canned replies and heuristic guard decisions, so the
// web page and the iPhone app can be exercised without an API key. Nothing here
// calls Claude.

import { fallbackDecision, type GuardInput } from "../guard";
import { ReplyLineParser } from "../replyParser";
import type { Decision, RepliesRequest, Reply } from "../types";

const GREETING = [
  "\u{1F44B} | Hi! Good to see you.",
  "\u{1F60A} | I'm doing good today.",
  "❓ | How are you?",
  "⏳ | Give me a minute, please.",
];

const INTERVIEW = [
  "\u{1F4BC} | I work hard and I like helping people.",
  "\u{1F914} | Can you ask that another way?",
  "⏳ | I need a moment to think.",
  "\u{1F642} | I'm a little nervous, but I'm ready.",
];

const GENERAL = [
  "\u{1F44D} | Yes.",
  "\u{1F44E} | No, thank you.",
  "❓ | Can you say that again?",
  "⏳ | Give me a minute, please.",
];

const MORE = [
  "\u{1F642} | Okay.",
  "\u{1F937} | I'm not sure.",
  "\u{1F5E3}️ | Tell me more.",
  "\u{1F6D1} | I want to stop for now.",
];

export function mockReplyLines(input: RepliesRequest): string[] {
  if (input.avoid && input.avoid.length > 0) return MORE;
  const heard = input.heard.toLowerCase();
  if (/\b(job|work|interview|yourself|experience|hire|strength)/.test(heard)) return INTERVIEW;
  if (/\b(hi|hello|hey|good (morning|afternoon|evening)|how are you)\b/.test(heard)) return GREETING;
  return GENERAL;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });

/**
 * Stream canned replies through the real line parser, a few characters at a time
 * with a pause between lines, so clients see the same incremental behaviour as live.
 */
export async function mockReplies(
  input: RepliesRequest,
  onReply: (index: number, reply: Reply) => void,
  signal: AbortSignal,
): Promise<number> {
  const parser = new ReplyLineParser();
  const text = mockReplyLines(input).join("\n");
  let index = 0;
  for (let i = 0; i < text.length && !signal.aborted; i += 7) {
    const chunk = text.slice(i, i + 7);
    for (const reply of parser.push(chunk)) onReply(index++, reply);
    if (chunk.includes("\n")) await sleep(220, signal);
  }
  if (!signal.aborted) for (const reply of parser.finish()) onReply(index++, reply);
  return index;
}

/** Same rule as the offline fallback: hold on a clearly erratic trace, otherwise speak. */
export function mockDecision(input: GuardInput): Decision {
  return fallbackDecision(input);
}
