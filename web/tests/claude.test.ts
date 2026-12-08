// The live Claude path cannot be exercised without an API key, so these tests replace
// the SDK's network methods and check what is sent and how responses are handled.

import Anthropic from "@anthropic-ai/sdk";
import { Messages } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { describeModelError, isAbort, judgeIntent, ModelCallError, streamReplies } from "@/lib/server/claude";
import type { IntentRequest, RepliesRequest, Reply } from "@/lib/types";

const REQUEST: RepliesRequest = {
  heard: "Hi Luke! How are you today?",
  persona: { name: "Luke", about: "Luke is 35." },
  history: [{ heard: "Hello", said: null }],
};

const INTENT: IntentRequest = {
  heard: "Why do you want this job?",
  replies: [{ emoji: "👍", text: "Yes." }, { emoji: "👎", text: "No." }, null, null],
  highlighted: 0,
  events: [
    { t: -400, type: "swipe", direction: "left" },
    { t: -250, type: "swipe", direction: "right" },
    { t: -100, type: "swipe", direction: "up" },
    { t: 0, type: "pinch", direction: null },
  ],
  history: [],
};

const usage = (output: number) => ({
  input_tokens: 100,
  output_tokens: output,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 700,
  iterations: null,
});

const text = (t: string) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } });
const start = { type: "message_start", message: { usage: usage(1) } };
const delta = (stop: string, output: number) => ({ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: output } });

/** Stand-in for the SDK's message stream: yields the given events, then reports the final message. */
function fakeStream(events: unknown[], stopReason: string, output = 40, failAfter?: number) {
  return {
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < events.length; i++) {
        if (failAfter !== undefined && i === failAfter) throw new Anthropic.APIConnectionError({ message: "dropped" });
        yield events[i];
      }
    },
    finalMessage: async () => ({ stop_reason: stopReason, usage: usage(output), content: [] }),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn = (...args: any[]) => any;
let streamSpy: MockInstance<AnyFn>;
let createSpy: MockInstance<AnyFn>;

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "test-key-not-real";
  delete process.env.QUICKTALK_MODEL;
  delete process.env.QUICKTALK_REPLIES_MODEL;
  streamSpy = vi.spyOn(Messages.prototype, "stream") as unknown as MockInstance<AnyFn>;
  createSpy = vi.spyOn(Messages.prototype, "create") as unknown as MockInstance<AnyFn>;
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function runReplies(stream: ReturnType<typeof fakeStream>) {
  streamSpy.mockImplementation(() => stream);
  const got: { index: number; reply: Reply }[] = [];
  const result = await streamReplies(REQUEST, (index, reply) => got.push({ index, reply }), new AbortController().signal);
  return { got, result };
}

describe("streamReplies", () => {
  it("emits replies as lines complete and reports usage", async () => {
    const { got, result } = await runReplies(
      fakeStream(
        [start, text("👍 | Yes, I"), text(" am good.\n👎 | Not"), text(" today.\n❓ | And you?\n⏳ | One minute."), delta("end_turn", 40)],
        "end_turn",
      ),
    );
    expect(got.map((g) => g.index)).toEqual([0, 1, 2, 3]);
    expect(got.map((g) => g.reply.text)).toEqual(["Yes, I am good.", "Not today.", "And you?", "One minute."]);
    expect(result.outcome).toEqual({ kind: "complete", count: 4 });
    expect(result.tokens).toBe(100 + 40 + 700);
  });

  it("sends the request shape claude-haiku-5-5 accepts for replies", async () => {
    await runReplies(fakeStream([start, text("👍 | Yes.\n"), delta("end_turn", 5)], "end_turn"));
    const [params, options] = streamSpy.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, unknown>];
    expect(params.model).toBe("claude-haiku-5-5");
    expect(params.output_config).toEqual({ effort: "low" });
    // Thinking is off for speed, and Haiku has no server-side refusal fallback or fast mode.
    expect(params.thinking).toEqual({ type: "disabled" });
    expect(params.max_tokens).toBeLessThanOrEqual(2000);
    for (const banned of ["temperature", "top_p", "top_k", "tool_choice", "betas", "fallbacks", "speed"]) expect(params).not.toHaveProperty(banned);

    // Stable instructions and persona are cached system blocks; the turn is one user message.
    const system = params.system as { text: string; cache_control?: unknown }[];
    expect(system).toHaveLength(2);
    expect(system.every((block) => block.cache_control)).toBe(true);
    expect(system[1]!.text).toContain("Luke is 35.");
    const messages = params.messages as { role: string; content: string }[];
    expect(messages).toHaveLength(1);
    expect(messages[0]!.role).toBe("user");
    expect(messages[0]!.content).toContain("Hi Luke! How are you today?");
    expect(messages[0]!.content).toContain("Luke: (did not reply)");
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it("reads the replies model id from QUICKTALK_REPLIES_MODEL", async () => {
    process.env.QUICKTALK_REPLIES_MODEL = "some-other-model";
    await runReplies(fakeStream([start, text("👍 | Yes.\n"), delta("end_turn", 5)], "end_turn"));
    expect((streamSpy.mock.calls[0]![0] as { model: string }).model).toBe("some-other-model");
  });

  it("reports a refusal instead of treating partial output as replies", async () => {
    const { got, result } = await runReplies(fakeStream([start, text("👍 | Ye"), delta("refusal", 3)], "refusal", 3));
    expect(got).toEqual([]);
    expect(result.outcome).toEqual({ kind: "refused" });
    expect(result.tokens).toBeGreaterThan(0);
  });

  it("drops the cut-off line when output hits max_tokens", async () => {
    const { got, result } = await runReplies(
      fakeStream([start, text("👍 | Yes.\n👎 | No.\n❓ | What do you"), delta("max_tokens", 1500)], "max_tokens", 1500),
    );
    expect(got.map((g) => g.reply.text)).toEqual(["Yes.", "No."]);
    expect(result.outcome).toEqual({ kind: "truncated", count: 2 });
  });

  const fallback = { type: "content_block_start", index: 1, content_block: { type: "fallback" } };

  it("keeps what was sent and carries on when a fallback model takes over mid-line", async () => {
    const { got, result } = await runReplies(
      fakeStream(
        [start, text("👍 | Yes, I am good.\n👎 | Not to"), fallback, text("day.\n❓ | And you?\n⏳ | One minute."), delta("end_turn", 30)],
        "end_turn",
      ),
    );
    expect(got.map((g) => [g.index, g.reply.text])).toEqual([
      [0, "Yes, I am good."],
      [1, "Not today."],
      [2, "And you?"],
      [3, "One minute."],
    ]);
    expect(result.outcome).toEqual({ kind: "complete", count: 4 });
  });

  it("never re-sends an index if the fallback model starts over", async () => {
    const { got } = await runReplies(
      fakeStream(
        [start, text("👍 | Yes, I am good.\n👎 | Not to"), fallback, text("👍 | Yes, I am good.\n👎 | Not today.\n❓ | And you?\n⏳ | One minute.\n"), delta("end_turn", 30)],
        "end_turn",
      ),
    );
    expect(got.map((g) => [g.index, g.reply.text])).toEqual([
      [0, "Yes, I am good."],
      [1, "Not today."],
      [2, "And you?"],
      [3, "One minute."],
    ]);
  });

  it("charges the output cap when the stream breaks before final usage arrives", async () => {
    streamSpy.mockImplementation(() =>
      fakeStream([start, text("👍 | Yes.\n"), text("👎 | N"), delta("end_turn", 9)], "end_turn", 9, 2));
    const got: number[] = [];
    const error = await streamReplies(REQUEST, (index) => got.push(index), new AbortController().signal).catch((e) => e);
    expect(error).toBeInstanceOf(ModelCallError);
    expect((error as ModelCallError).delivered).toBe(1);
    // Input and cache tokens from message_start, plus max_tokens for the output nobody reported.
    expect((error as ModelCallError).tokens).toBe(100 + 700 + 1500);
    expect(got).toEqual([0]);
    expect(describeModelError(error)).toBe("Could not reach the reply service. Try again.");
  });

  it("charges the same way when the client aborts mid-stream", async () => {
    const stream = fakeStream([start, text("👍 | Yes.\n")], "end_turn");
    streamSpy.mockImplementation(() => ({
      async *[Symbol.asyncIterator]() {
        yield* stream;
        throw new Anthropic.APIUserAbortError();
      },
      finalMessage: stream.finalMessage,
    }));
    const error = await streamReplies(REQUEST, () => {}, new AbortController().signal).catch((e) => e);
    expect(isAbort(error)).toBe(true);
    expect((error as ModelCallError).tokens).toBe(100 + 700 + 1500);
  });

  it("charges for both models when a call breaks after a fallback", async () => {
    streamSpy.mockImplementation(() => fakeStream([start, text("👍 | Yes.\n"), fallback, text("👎 | N")], "end_turn", 9, 3));
    const error = await streamReplies(REQUEST, () => {}, new AbortController().signal).catch((e) => e);
    expect((error as ModelCallError).tokens).toBe(2 * (100 + 700 + 1500));
  });

  it("charges nothing when the call fails before the model starts", async () => {
    streamSpy.mockImplementation(() => fakeStream([start], "end_turn", 0, 0));
    const error = await streamReplies(REQUEST, () => {}, new AbortController().signal).catch((e) => e);
    expect((error as ModelCallError).tokens).toBe(0);
  });

  it("charges the reported usage when it fails after final usage arrived", async () => {
    streamSpy.mockImplementation(() => fakeStream([start, text("👍 | Yes.\n"), delta("end_turn", 9), text("x")], "end_turn", 9, 3));
    const error = await streamReplies(REQUEST, () => {}, new AbortController().signal).catch((e) => e);
    expect((error as ModelCallError).tokens).toBe(100 + 700 + 9);
  });
});

describe("judgeIntent", () => {
  const message = (body: string, stop = "end_turn") => ({
    stop_reason: stop,
    usage: usage(60),
    content: [{ type: "thinking", thinking: "" }, { type: "text", text: body }],
  });

  it("returns the model's decision with confidence clamped to 0..1", async () => {
    createSpy.mockImplementation(async () =>
      message('{"decision":"hold","confidence":1.4,"reason":" Fast swipes in every direction came right before the pinch. "}'));
    const { decision, tokens } = await judgeIntent(INTENT, new AbortController().signal);
    expect(decision).toEqual({
      decision: "hold",
      confidence: 1,
      reason: "Fast swipes in every direction came right before the pinch.",
    });
    expect(tokens).toBe(100 + 60 + 700);
  });

  it("asks for structured output with low effort and the refusal fallback", async () => {
    createSpy.mockImplementation(async () => message('{"decision":"speak","confidence":0.8,"reason":"Steady."}'));
    await judgeIntent(INTENT, new AbortController().signal);
    const params = createSpy.mock.calls[0]![0] as unknown as Record<string, unknown>;
    expect(params.model).toBe("claude-opus-5-5");
    expect(params.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(params.fallbacks).toBe("default");
    for (const banned of ["temperature", "top_p", "top_k", "thinking", "tool_choice", "stream"]) expect(params).not.toHaveProperty(banned);

    const config = params.output_config as { effort: string; format: { type: string; schema: Record<string, unknown> } };
    expect(config.effort).toBe("low");
    expect(config.format.type).toBe("json_schema");
    expect(config.format.schema).toMatchObject({
      type: "object",
      required: ["decision", "confidence", "reason"],
      additionalProperties: false,
    });

    const content = (params.messages as { content: string }[])[0]!.content;
    expect(content).toContain("-400 swipe left");
    expect(content).toContain("0 pinch (confirming pinch)");
    expect(content).toContain("inputs after the confirming pinch: 0");
    expect(content).toContain("up: 👍 Yes.");
    expect(content).toContain("down: (not shown yet)");
  });

  it("fails, keeping the usage, on a refusal, a max_tokens stop, or malformed output", async () => {
    for (const reply of [message("", "refusal"), message('{"decision":"hol', "max_tokens"), message("not json"), message('{"decision":"maybe","confidence":1,"reason":"x"}')]) {
      createSpy.mockImplementation(async () => reply);
      const error = await judgeIntent(INTENT, new AbortController().signal).catch((e) => e);
      expect(error).toBeInstanceOf(ModelCallError);
      expect((error as ModelCallError).tokens).toBe(860);
    }
  });
});

describe("judgeIntent with input around the pinch", () => {
  const ok = { stop_reason: "end_turn", usage: usage(60), content: [{ type: "text", text: '{"decision":"speak","confidence":0.7,"reason":"Steady."}' }] };

  it("labels the right event as the confirming pinch when input followed it", async () => {
    createSpy.mockImplementation(async () => ok);
    const events: IntentRequest["events"] = [
      { t: -900, type: "swipe", direction: "up" },
      { t: 0, type: "pinch", direction: null },
      { t: 120, type: "swipe", direction: "up" },
    ];
    await judgeIntent({ ...INTENT, events }, new AbortController().signal);
    const content = (createSpy.mock.calls[0]![0] as { messages: { content: string }[] }).messages[0]!.content;
    expect(content).toContain("-900 swipe up\n0 pinch (confirming pinch)\n120 swipe up\n</gesture_trace>");
    expect(content).toContain("swipes: 2, pinches: 1");
    expect(content).toContain("pause before the confirming pinch: 900 ms");
    expect(content).toContain("inputs after the confirming pinch: 1");
    expect(content).toContain("rule-based screen: unclear (one more input straight after the pinch)");
  });

  it("charges an estimate when the call times out or is cancelled, since no usage comes back", async () => {
    for (const failure of [new Anthropic.APIConnectionTimeoutError(), new Anthropic.APIUserAbortError()]) {
      createSpy.mockImplementation(async () => {
        throw failure;
      });
      const error = await judgeIntent(INTENT, new AbortController().signal).catch((e) => e);
      expect(error).toBeInstanceOf(ModelCallError);
      expect((error as ModelCallError).tokens).toBeGreaterThan(1200);
    }
  });

  it("charges nothing when the request was rejected outright", async () => {
    createSpy.mockImplementation(async () => {
      throw new Anthropic.APIConnectionError({ message: "refused" });
    });
    const error = await judgeIntent(INTENT, new AbortController().signal).catch((e) => e);
    expect((error as ModelCallError).tokens).toBe(0);
  });
});

describe("describeModelError", () => {
  const make = <T>(Ctor: new (...args: never[]) => T, status: number, type: string): T =>
    new (Ctor as unknown as new (s: number, e: unknown, m: string, h: Headers, t: string) => T)(status, { type }, "x", new Headers(), type);

  it("maps SDK error classes to plain messages", () => {
    expect(describeModelError(make(Anthropic.RateLimitError, 429, "rate_limit_error"))).toMatch(/busy/);
    expect(describeModelError(make(Anthropic.AuthenticationError, 401, "authentication_error"))).toMatch(/not set up/);
    expect(describeModelError(make(Anthropic.NotFoundError, 404, "not_found_error"))).toMatch(/not set up/);
    expect(describeModelError(make(Anthropic.InternalServerError, 500, "api_error"))).toMatch(/had a problem/);
    expect(describeModelError(new Anthropic.APIConnectionTimeoutError())).toMatch(/too long/);
    expect(describeModelError(new Error("anything else"))).toMatch(/Could not write replies/);
  });

  it("recognises an overload reported in the middle of a stream by its type", () => {
    const midStream = make(Anthropic.APIError, 200, "overloaded_error");
    expect(describeModelError(new ModelCallError(midStream, 0))).toMatch(/busy/);
  });
});
