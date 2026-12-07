import { describe, expect, it } from "vitest";

import { mockReplies, mockReplyLines } from "@/lib/server/mock";
import { sseEvent } from "@/lib/server/sse";
import { parseReplyLine } from "@/lib/replyParser";
import type { Reply } from "@/lib/types";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("sseEvent", () => {
  it("frames an event as an event line, one data line, and a blank line", () => {
    expect(decode(sseEvent("reply", { index: 0, emoji: "👍", text: "Yes." }))).toBe(
      'event: reply\ndata: {"index":0,"emoji":"👍","text":"Yes."}\n\n',
    );
    expect(decode(sseEvent("done", {}))).toBe("event: done\ndata: {}\n\n");
  });

  it("keeps data on one line even when the text contains a newline", () => {
    const frame = decode(sseEvent("error", { message: "line one\nline two" }));
    expect(frame.split("\n")).toHaveLength(4); // event, data, and the two empty strings after the blank line
    expect(JSON.parse(frame.split("\n")[1]!.slice("data: ".length))).toEqual({ message: "line one\nline two" });
  });
});

describe("mock mode", () => {
  const request = (heard: string, avoid?: string[]) => ({ heard, persona: { name: "Luke", about: "" }, history: [], avoid });

  it("has four well-formed canned replies for every case", () => {
    for (const input of [request("Hi Luke!"), request("Why do you want this job?"), request("Tea?"), request("Tea?", ["Yes."])]) {
      const lines = mockReplyLines(input);
      expect(lines).toHaveLength(4);
      for (const line of lines) expect(parseReplyLine(line)).not.toBeNull();
    }
  });

  it("streams the canned replies in order with indexes 0 to 3", async () => {
    const got: { index: number; reply: Reply }[] = [];
    const count = await mockReplies(request("Hi Luke!"), (index, reply) => got.push({ index, reply }), new AbortController().signal);
    expect(count).toBe(4);
    expect(got.map((g) => g.index)).toEqual([0, 1, 2, 3]);
    expect(got[0]!.reply.text).toBe("Hi! Good to see you.");
  });

  it("stops when the client goes away", async () => {
    const abort = new AbortController();
    const got: number[] = [];
    await mockReplies(request("Hi Luke!"), (index) => { got.push(index); abort.abort(); }, abort.signal);
    expect(got).toEqual([0]);
  });
});
