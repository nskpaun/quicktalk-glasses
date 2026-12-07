import { fallbackDecision, precheck } from "@/lib/guard";
import { judgeIntent, ModelCallError } from "@/lib/server/claude";
import { clientIp, isMock, json, limited, readBody, requireAuth } from "@/lib/server/http";
import { dailyTokenCap, hitRateLimit, RATE, recordTokens, tokensRemaining } from "@/lib/server/limits";
import { mockDecision } from "@/lib/server/mock";
import { getStore, limitsEnforced } from "@/lib/server/store";
import type { Decision, GuardSource } from "@/lib/types";
import { LIMITS, parseIntentRequest } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function respond(decision: Decision, source: GuardSource): Response {
  // The body is exactly the contract. Where the decision came from is a header.
  return json(decision, 200, { "X-QuickTalk-Guard-Source": source });
}

/**
 * Was the confirming pinch a deliberate choice?
 *
 *   1. precheck: obviously calm input is "speak" with no model call.
 *   2. model:    everything else is judged on the gesture trace and the conversation.
 *   3. fallback: if the model cannot be used, hold only on a clearly erratic trace.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = await requireAuth(request);
  if (denied) return denied;

  const store = getStore();
  let budgetLeft = true;
  try {
    const rate = await hitRateLimit(store, "api", clientIp(request), RATE.api.max, RATE.api.windowSeconds);
    if (!rate.ok) return limited("too many requests; slow down", rate.retryAfterSeconds);
    // No budget also covers a deployment whose store cannot enforce one.
    budgetLeft = isMock() || (limitsEnforced() && (await tokensRemaining(store, dailyTokenCap())) > 0);
  } catch (error) {
    console.error("[quicktalk] limit store unavailable", error);
    return limited("limit store unavailable");
  }

  const raw = await readBody(request, LIMITS.bodyBytes);
  if (raw === null) return json({ error: "too_large", detail: "request body too large" }, 413);
  const parsed = parseIntentRequest(raw);
  if (!parsed.ok) return json({ error: parsed.status === 413 ? "too_large" : "invalid", detail: parsed.detail }, parsed.status);
  const input = parsed.data;

  const quick = precheck(input);
  if (quick) return respond(quick, "precheck");

  if (isMock()) return respond(mockDecision(input), "mock");

  // With the daily budget spent (or not enforceable), the guard still answers, without
  // spending: the wearer already has their replies and should not lose the ability to say one.
  if (!budgetLeft) return respond(fallbackDecision(input), "fallback");

  try {
    const { decision, tokens } = await judgeIntent(input, request.signal);
    await recordTokens(store, tokens).catch((error) => console.error("[quicktalk] could not record token usage", error));
    return respond(decision, "model");
  } catch (error) {
    if (error instanceof ModelCallError) {
      await recordTokens(store, error.tokens).catch(() => {});
      console.error("[quicktalk] guard call failed; using the rule-based fallback", error.original);
    } else {
      console.error("[quicktalk] guard call failed; using the rule-based fallback", error);
    }
    return respond(fallbackDecision(input), "fallback");
  }
}
