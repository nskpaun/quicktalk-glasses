// Request validation and input size limits. Everything a client sends is checked here
// before it can reach the model, so the limits also bound what one request can cost.

import { z } from "zod";
import type { IntentRequest, RepliesRequest } from "./types";

export const LIMITS = {
  bodyBytes: 32 * 1024,
  heardChars: 600,
  personaNameChars: 60,
  personaAboutChars: 1500,
  historyTurns: 8,
  saidChars: 300,
  avoidItems: 12,
  replyTextChars: 200,
  replyEmojiChars: 16,
  events: 200,
  eventWindowMs: 60_000,
} as const;

const turn = z.object({
  heard: z.string().max(LIMITS.heardChars),
  said: z.string().max(LIMITS.saidChars).nullable(),
});

const history = z.array(turn).max(LIMITS.historyTurns).default([]);

const reply = z.object({
  emoji: z.string().max(LIMITS.replyEmojiChars),
  text: z.string().min(1).max(LIMITS.replyTextChars),
});

const gestureEvent = z
  .object({
    t: z.number().min(-LIMITS.eventWindowMs).max(1000),
    type: z.enum(["swipe", "turn", "pinch", "back"]),
    direction: z.enum(["up", "right", "down", "left", "cw", "ccw"]).nullable().optional(),
  })
  .transform((e) => ({ t: e.t, type: e.type, direction: e.direction ?? null }));

export const repliesRequestSchema = z.object({
  heard: z.string().trim().min(1).max(LIMITS.heardChars),
  persona: z.object({
    name: z.string().trim().min(1).max(LIMITS.personaNameChars),
    about: z.string().max(LIMITS.personaAboutChars),
  }),
  history,
  avoid: z.array(z.string().max(LIMITS.replyTextChars)).max(LIMITS.avoidItems).optional(),
});

export const intentRequestSchema = z.object({
  heard: z.string().max(LIMITS.heardChars),
  replies: z.array(reply.nullable()).length(4),
  highlighted: z.number().int().min(0).max(3),
  events: z.array(gestureEvent).min(1).max(LIMITS.events),
  history,
});

export type Parsed<T> = { ok: true; data: T } | { ok: false; status: 400 | 413; detail: string };

function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "invalid request";
  const path = issue.path.join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

/** Parse a raw JSON body against a schema. Oversized bodies are rejected before parsing. */
export function parseJsonBody<T>(raw: string, schema: z.ZodType<T>): Parsed<T> {
  if (Buffer.byteLength(raw, "utf8") > LIMITS.bodyBytes) {
    return { ok: false, status: 413, detail: "request body too large" };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, detail: "body is not valid JSON" };
  }
  const result = schema.safeParse(json);
  if (!result.success) return { ok: false, status: 400, detail: firstIssue(result.error) };
  return { ok: true, data: result.data };
}

export function parseRepliesRequest(raw: string): Parsed<RepliesRequest> {
  return parseJsonBody<RepliesRequest>(raw, repliesRequestSchema);
}

export function parseIntentRequest(raw: string): Parsed<IntentRequest> {
  return parseJsonBody<IntentRequest>(raw, intentRequestSchema);
}
