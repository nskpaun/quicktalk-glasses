// Browser-side calls to the QuickTalk API. The session cookie is sent automatically.

import type { Decision, GuardSource, IntentRequest, RepliesRequest, Reply } from "../types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function failure(response: Response): Promise<ApiError> {
  let detail = "";
  try {
    const body = (await response.json()) as { detail?: string };
    detail = body.detail ?? "";
  } catch {
    // No JSON body.
  }
  if (response.status === 401) return new ApiError(401, "Locked. Enter the passcode again.");
  if (response.status === 429) return new ApiError(429, detail ? `Limit reached: ${detail}.` : "Limit reached. Try again later.");
  return new ApiError(response.status, detail ? `Request refused: ${detail}.` : "Something went wrong. Try again.");
}

export type UnlockResult = "ok" | "wrong" | "limited" | "error";

export async function unlock(passcode: string): Promise<UnlockResult> {
  try {
    const response = await fetch("/api/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode }),
    });
    if (response.ok) return "ok";
    if (response.status === 401) return "wrong";
    if (response.status === 429) return "limited";
    return "error";
  } catch {
    return "error";
  }
}

export async function lock(): Promise<void> {
  try {
    await fetch("/api/unlock", { method: "DELETE" });
  } catch {
    // The cookie expires on its own.
  }
}

/**
 * POST /api/replies and read the event stream. `onReply` fires as each reply arrives.
 * Resolves on "done". Throws ApiError on an HTTP error, on an "error" event (status
 * 200: the server says the set is unusable), or when the stream ends early (status 0:
 * the connection was lost; replies already received were complete).
 */
export async function fetchReplies(
  body: RepliesRequest,
  onReply: (index: number, reply: Reply) => void,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch("/api/replies", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body) throw await failure(response);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;

  const handle = (block: string) => {
    let event = "";
    let data = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data = line.slice(5).trim();
    }
    if (!event) return;
    const payload = data ? (JSON.parse(data) as Record<string, unknown>) : {};
    if (event === "reply") {
      const index = Number(payload.index);
      if (Number.isInteger(index) && index >= 0 && index <= 3) {
        onReply(index, { emoji: String(payload.emoji ?? ""), text: String(payload.text ?? "") });
      }
    } else if (event === "done") {
      finished = true;
    } else if (event === "error") {
      throw new ApiError(200, String(payload.message ?? "Could not get replies."));
    }
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end = buffer.indexOf("\n\n");
    while (end >= 0) {
      handle(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf("\n\n");
    }
  }
  if (!finished) throw new ApiError(0, "The replies stopped arriving. Try again.");
}

export async function fetchIntent(body: IntentRequest): Promise<{ decision: Decision; source: GuardSource | null }> {
  const response = await fetch("/api/intent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw await failure(response);
  const decision = (await response.json()) as Decision;
  const source = response.headers.get("X-QuickTalk-Guard-Source") as GuardSource | null;
  return { decision, source };
}
