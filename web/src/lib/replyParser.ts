// Incremental parser for the reply stream.
//
// The model writes one reply per line as `emoji | text`. Text arrives in arbitrary
// chunks, so the parser buffers until it sees a newline and returns each reply the
// moment its line is complete. finish() flushes a last line that had no newline.
//
// Whatever this returns can be shown as an option and spoken aloud as the wearer's
// own words, so a line counts as a reply only if it starts with an emoji. Preambles,
// table headers and other commentary are dropped.

import type { Reply } from "./types";

export const MAX_REPLIES = 4;
const MAX_TEXT_CHARS = 160;

// One emoji as a person sees it: a flag pair, a keycap, or a pictograph with any
// modifiers and zero-width-joiner continuations.
const EMOJI =
  /^(?:\p{Regional_Indicator}{2}|[0-9#*]️?⃣|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?)*)/u;

function cleanText(text: string): string {
  // Drop Markdown emphasis: paired markers anywhere, stray ones at either end.
  let out = text.replace(/\*\*|__/g, "").trim().replace(/^[*_`]+|[*_`]+$/g, "").trim();
  // Drop one pair of wrapping quotes if the model added them.
  const quoted = /^["“'](.*)["”']$/su.exec(out);
  if (quoted?.[1]) out = quoted[1].trim();
  out = out.replace(/\s+/g, " ");
  if (out.length > MAX_TEXT_CHARS) out = out.slice(0, MAX_TEXT_CHARS).trimEnd();
  return out;
}

/** Parse one complete line. Returns null for blank lines and anything that is not a reply. */
export function parseReplyLine(line: string): Reply | null {
  let body = line.trim();
  // A Markdown table row: drop the outer bars so the cells read as `emoji | text`.
  if (body.startsWith("|")) body = body.slice(1).replace(/\|$/, "").trim();
  // Strip list markers such as "1.", "2)", "-", "*", then any opening emphasis
  // (but not the "*" of a keycap emoji).
  body = body.replace(/^(?:\d+[.)]|[-*•])\s+/, "").replace(/^[*_`]+(?![\uFE0F\u20E3])/, "").trim();

  // Every reply starts with an emoji. A line that does not is commentary ("Here are
  // four replies:"), a table header or a rule, and must not be offered or spoken.
  const emoji = EMOJI.exec(body)?.[0];
  if (!emoji) return null;

  // The bar separates emoji from text only when no words come before it. Otherwise
  // the line has no separator and the bar belongs to the text.
  const rest = body.slice(emoji.length);
  const bar = rest.indexOf("|");
  const separated = bar >= 0 && !/[\p{L}\p{N}]/u.test(rest.slice(0, bar));
  const text = cleanText(separated ? rest.slice(bar + 1) : rest.replace(/^\s*[:\-–—]\s+/, ""));
  return text ? { emoji, text } : null;
}

export class ReplyLineParser {
  private buffer = "";
  /** A half-written line left from before a model switch. */
  private carry = "";
  /** Texts returned so far, lower-cased, to drop repeats. */
  private seen: string[] = [];

  /** Feed a chunk of streamed text. Returns the replies completed by this chunk, in order. */
  push(chunk: string): Reply[] {
    this.buffer += chunk;
    const out: Reply[] = [];
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      this.take(line, out);
      newline = this.buffer.indexOf("\n");
    }
    return out;
  }

  /**
   * Another model took over the stream (a refusal fallback). It carries on from the
   * text already written, so the line in progress is kept and joined to what comes
   * next. Replies already returned stay as they are.
   */
  switchModel(): void {
    this.carry += this.buffer;
    this.buffer = "";
  }

  /** Call once when the stream ends cleanly. Returns the final reply if one was pending. */
  finish(): Reply[] {
    const out: Reply[] = [];
    this.take(this.buffer, out);
    this.buffer = "";
    return out;
  }

  /** Number of replies returned so far. The next reply gets this index. */
  get count(): number {
    return this.seen.length;
  }

  private take(line: string, out: Reply[]): void {
    if (this.carry) {
      // First line after a model switch. Normally it finishes the line that was cut.
      // If the new model began a fresh `emoji | text` line instead, the cut line is
      // dropped rather than glued onto it.
      const startsFresh = line.includes("|") && parseReplyLine(line) !== null;
      if (!startsFresh) line = this.carry + line;
      this.carry = "";
    }
    if (this.seen.length >= MAX_REPLIES) return;
    const reply = parseReplyLine(line);
    if (!reply) return;
    // The same words twice are not two options (and a model that starts over after a
    // switch repeats what was already sent).
    const key = reply.text.toLowerCase();
    if (this.seen.includes(key)) return;
    this.seen.push(key);
    out.push(reply);
  }
}
