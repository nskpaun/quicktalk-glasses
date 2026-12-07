// Server-sent event framing for /api/replies.
//
// Every event is exactly:
//   event: <name>\n
//   data: <one line of JSON>\n
//   \n
// No comments, ids, retry fields or multi-line data are ever sent, so a client can
// split on a blank line and read the two fields.

const encoder = new TextEncoder();

export function sseEvent(event: "reply" | "done" | "error", data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export const SSE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
};
