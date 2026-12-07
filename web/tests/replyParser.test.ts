import { describe, expect, it } from "vitest";

import { parseReplyLine, ReplyLineParser } from "@/lib/replyParser";

const FOUR = "👍 | Yes, I would like that.\n👎 | No, thank you.\n❓ | What do you mean?\n⏳ | Give me a minute, please.";

describe("parseReplyLine", () => {
  it("splits emoji and text at the bar", () => {
    expect(parseReplyLine("👍 | Yes, please.")).toEqual({ emoji: "👍", text: "Yes, please." });
  });

  it("keeps a bar that appears inside the text", () => {
    expect(parseReplyLine("🤔 | This | or that?")).toEqual({ emoji: "🤔", text: "This | or that?" });
  });

  it("handles multi-codepoint emoji", () => {
    expect(parseReplyLine("🗣️ | Tell me more.")?.emoji).toBe("🗣️");
    expect(parseReplyLine("👍🏽 | Sounds good.")?.emoji).toBe("👍🏽");
    expect(parseReplyLine("👨‍👩‍👦 | I live with my Mom and Dad.")?.emoji).toBe("👨‍👩‍👦");
  });

  it("strips list markers and wrapping quotes", () => {
    expect(parseReplyLine('1. 👍 | "Yes."')).toEqual({ emoji: "👍", text: "Yes." });
    expect(parseReplyLine("- 👎 | No.")).toEqual({ emoji: "👎", text: "No." });
  });

  it("accepts a line with a leading emoji and no bar", () => {
    expect(parseReplyLine("😊 I'm good today.")).toEqual({ emoji: "😊", text: "I'm good today." });
  });

  it("rejects a line with a bar when it does not start with an emoji", () => {
    expect(parseReplyLine("yes | Okay.")).toBeNull();
    expect(parseReplyLine("Here you go: yes | no")).toBeNull();
    expect(parseReplyLine("| Emoji | Reply |")).toBeNull();
    expect(parseReplyLine("|---|---|")).toBeNull();
    expect(parseReplyLine("| :-- | :-- |")).toBeNull();
  });

  it("reads a reply written as a Markdown table row", () => {
    expect(parseReplyLine("| 👍 | Yes. |")).toEqual({ emoji: "👍", text: "Yes." });
  });

  it("strips Markdown emphasis around the emoji and the text", () => {
    expect(parseReplyLine("**👍 | Yes.**")).toEqual({ emoji: "👍", text: "Yes." });
    expect(parseReplyLine("**👍** | **Yes.**")).toEqual({ emoji: "👍", text: "Yes." });
    expect(parseReplyLine("👍 | *Yes.*")).toEqual({ emoji: "👍", text: "Yes." });
  });

  it("keeps keycap emoji, including the asterisk keycap", () => {
    expect(parseReplyLine("1️⃣ | One.")).toEqual({ emoji: "1️⃣", text: "One." });
    expect(parseReplyLine("*️⃣ | Star.")?.emoji).toBe("*️⃣");
  });

  it("treats a bar that comes after words as part of the text", () => {
    expect(parseReplyLine("👍 Yes | sure")).toEqual({ emoji: "👍", text: "Yes | sure" });
  });

  it("rejects blank lines, commentary and lines with no text", () => {
    expect(parseReplyLine("")).toBeNull();
    expect(parseReplyLine("   ")).toBeNull();
    expect(parseReplyLine("Here are four replies:")).toBeNull();
    expect(parseReplyLine("👍 |   ")).toBeNull();
  });
});

describe("ReplyLineParser", () => {
  it("emits each reply as soon as its line is complete", () => {
    const parser = new ReplyLineParser();
    expect(parser.push("👍 | Yes, I wou")).toEqual([]);
    expect(parser.push("ld like that.")).toEqual([]);
    expect(parser.push("\n👎")).toEqual([{ emoji: "👍", text: "Yes, I would like that." }]);
    expect(parser.push(" | No, thank you.\n")).toEqual([{ emoji: "👎", text: "No, thank you." }]);
    expect(parser.count).toBe(2);
  });

  it("gives the same result however the text is chunked", () => {
    const whole = new ReplyLineParser();
    const expected = [...whole.push(FOUR), ...whole.finish()];
    expect(expected).toHaveLength(4);

    // Split by UTF-16 code unit, which also cuts surrogate pairs in half.
    for (const size of [1, 2, 3, 5, 11]) {
      const parser = new ReplyLineParser();
      const got = [];
      for (let i = 0; i < FOUR.length; i += size) got.push(...parser.push(FOUR.slice(i, i + size)));
      got.push(...parser.finish());
      expect(got).toEqual(expected);
    }
  });

  it("returns several replies when one chunk completes several lines", () => {
    const parser = new ReplyLineParser();
    expect(parser.push("👍 | Yes.\n👎 | No.\n❓ | Wh")).toHaveLength(2);
  });

  it("flushes the last line without a trailing newline only on finish", () => {
    const parser = new ReplyLineParser();
    expect(parser.push("👍 | Yes.\n⏳ | Give me a minute.")).toHaveLength(1);
    expect(parser.finish()).toEqual([{ emoji: "⏳", text: "Give me a minute." }]);
    expect(parser.finish()).toEqual([]);
  });

  it("handles CRLF line endings and skips blank lines", () => {
    const parser = new ReplyLineParser();
    expect(parser.push("👍 | Yes.\r\n\r\n👎 | No.\r\n")).toEqual([
      { emoji: "👍", text: "Yes." },
      { emoji: "👎", text: "No." },
    ]);
  });

  it("never returns more than four replies", () => {
    const parser = new ReplyLineParser();
    const got = [...parser.push(`${FOUR}\n🙂 | A fifth one.\n🙃 | A sixth.\n`), ...parser.finish()];
    expect(got).toHaveLength(4);
    expect(parser.count).toBe(4);
  });

  it("does not let commentary or a table header take a reply slot", () => {
    const parser = new ReplyLineParser();
    const table = "Here you go: yes | no\n| Emoji | Reply |\n|---|---|\n| 👍 | Yes. |\n| 👎 | No. |\n| ❓ | What? |\n| ⏳ | One minute. |\n";
    expect(parser.push(table).map((r) => r.text)).toEqual(["Yes.", "No.", "What?", "One minute."]);
  });

  it("drops a reply that repeats one already returned", () => {
    const parser = new ReplyLineParser();
    expect(parser.push("👍 | Yes.\n🙂 | yes.\n👎 | No.\n").map((r) => r.text)).toEqual(["Yes.", "No."]);
    expect(parser.count).toBe(2);
  });

  it("joins a line cut by a model switch and keeps counting", () => {
    const parser = new ReplyLineParser();
    expect(parser.push("👍 | Yes, I am good.\n👎 | Not to")).toHaveLength(1);
    parser.switchModel();
    const rest = [...parser.push("day.\n❓ | And you?\n⏳ | One minute."), ...parser.finish()];
    expect(rest.map((r) => r.text)).toEqual(["Not today.", "And you?", "One minute."]);
    expect(parser.count).toBe(4);
  });

  it("drops the cut line if the new model starts a fresh line, and skips what it repeats", () => {
    const parser = new ReplyLineParser();
    parser.push("👍 | Yes, I am good.\n👎 | Not to");
    parser.switchModel();
    const rest = [...parser.push("👍 | Yes, I am good.\n👎 | Not today.\n❓ | And you?\n⏳ | One minute."), ...parser.finish()];
    expect(rest.map((r) => r.text)).toEqual(["Not today.", "And you?", "One minute."]);
    expect(parser.count).toBe(4);
  });

  it("finishes a cut line when the new model only adds the line break", () => {
    const parser = new ReplyLineParser();
    parser.push("👍 | Yes.\n👎 | Not today.");
    parser.switchModel();
    expect(parser.push("\n❓ | And you?\n").map((r) => r.text)).toEqual(["Not today.", "And you?"]);
  });

  it("skips a preamble line and still numbers replies from zero", () => {
    const parser = new ReplyLineParser();
    const got = parser.push(`Here are four replies:\n${FOUR}\n`);
    expect(got).toHaveLength(4);
    expect(got[0]).toEqual({ emoji: "👍", text: "Yes, I would like that." });
  });
});
