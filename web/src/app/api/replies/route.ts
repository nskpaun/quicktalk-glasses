import { describeModelError, isAbort, ModelCallError, streamReplies } from "@/lib/server/claude";
import { isMock, json, readBody, requireAuth, requireBudget } from "@/lib/server/http";
import { recordTokens } from "@/lib/server/limits";
import { mockReplies } from "@/lib/server/mock";
import { SSE_HEADERS, sseEvent } from "@/lib/server/sse";
import { getStore } from "@/lib/server/store";
import type { Reply } from "@/lib/types";
import { LIMITS, parseRepliesRequest } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Four replies for what the partner just said, as server-sent events.
 * Auth, limits and validation failures are plain JSON responses; once the stream
 * has started, failures arrive as an "error" event.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = await requireAuth(request);
  if (denied) return denied;

  const overLimit = await requireBudget(request);
  if (overLimit) return overLimit;

  const raw = await readBody(request, LIMITS.bodyBytes);
  if (raw === null) return json({ error: "too_large", detail: "request body too large" }, 413);
  const parsed = parseRepliesRequest(raw);
  if (!parsed.ok) return json({ error: parsed.status === 413 ? "too_large" : "invalid", detail: parsed.detail }, parsed.status);
  const input = parsed.data;

  // Stop the model call if the client goes away.
  const abort = new AbortController();
  request.signal.addEventListener("abort", () => abort.abort(), { once: true });

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: "reply" | "done" | "error", data: unknown) => {
        try {
          controller.enqueue(sseEvent(event, data));
        } catch {
          // The client disconnected; nothing left to deliver.
        }
      };
      const onReply = (index: number, reply: Reply) => send("reply", { index, emoji: reply.emoji, text: reply.text });

      let tokens = 0;
      try {
        if (isMock()) {
          await mockReplies(input, onReply, abort.signal);
          send("done", {});
        } else {
          const result = await streamReplies(input, onReply, abort.signal);
          tokens = result.tokens;
          const { outcome } = result;
          if (outcome.kind === "refused") {
            send("error", { message: "QuickTalk could not write replies for that. Try saying it another way." });
          } else if (outcome.count === 0) {
            send("error", { message: "No replies came back. Try again." });
          } else {
            // "truncated" with at least one full reply is still a usable, shorter set.
            send("done", {});
          }
        }
      } catch (error) {
        if (error instanceof ModelCallError) tokens = error.tokens;
        if (!isAbort(error) && !abort.signal.aborted) {
          console.error("[quicktalk] replies call failed", error instanceof ModelCallError ? error.original : error);
          if (error instanceof ModelCallError && error.delivered > 0) {
            // The connection broke after some complete replies were sent. They are
            // valid on their own, so end the stream normally with a shorter set.
            send("done", {});
          } else {
            send("error", { message: describeModelError(error) });
          }
        }
      } finally {
        try {
          await recordTokens(getStore(), tokens);
        } catch (error) {
          console.error("[quicktalk] could not record token usage", error);
        }
        try {
          controller.close();
        } catch {
          // Already closed by a cancel.
        }
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(body, { status: 200, headers: SSE_HEADERS });
}
