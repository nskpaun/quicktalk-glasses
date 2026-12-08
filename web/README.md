# QuickTalk Glasses: server and web prototype

Next.js (App Router) project. It serves the API used by the web prototype and the iPhone app,
and the web prototype itself at `/`.

## Run

```
npm install
cp .env.example .env.local   # then fill in values; never commit them
npm run dev                  # http://localhost:3000
```

To try everything without an Anthropic API key, set `QUICKTALK_MOCK=1`. The passcode and
session secret are still required.

```
npm run typecheck
npm run lint
npm test
npm run build && npm start
```

## Environment

| Name | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Read by the Anthropic SDK. Not needed in mock mode. |
| `QUICKTALK_PASSCODE` | Passcode for the web page and the Bearer token for the iPhone app. Unset means every request is refused. |
| `QUICKTALK_SESSION_SECRET` | Signs the session cookie. Unset means no cookie is issued or accepted. |
| `QUICKTALK_DAILY_TOKEN_CAP` | Daily token budget, counted from `response.usage`. Default 2000000. |
| `QUICKTALK_REPLIES_MODEL` | Model id for the four replies, where speed matters most. Default `claude-haiku-5-5`, with thinking off. |
| `QUICKTALK_MODEL` | Model id for the intent guard. Default `claude-opus-5-5`. |
| `QUICKTALK_MOCK` | `1` returns canned replies and rule-based guard decisions without calling Claude. |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST for the rate limit, the passcode lockout and the daily budget. Without them counters are kept in memory, per server instance, and reset on restart. |
| `QUICKTALK_ALLOW_MEMORY_LIMITS` | Only matters on Vercel without the Upstash variables. See below. |

### Limits on Vercel

On Vercel each warm instance has its own memory and loses it on every cold start, so the
in-memory counters do not limit anything there. Without the Upstash variables, a Vercel
deployment therefore refuses model-backed work: `POST /api/replies` returns
`429 {"error":"limit","detail":"limit store not configured"}` and `POST /api/intent` answers from
the rule-based fallback without calling Claude. Mock mode still works. Either set the Upstash
variables (recommended for anything public), or set `QUICKTALK_ALLOW_MEMORY_LIMITS=1` to accept
per-instance limits knowingly. The passcode lockout is also per instance in that case.

## API

All `/api/*` routes except `/api/health` and `/api/unlock` need `Authorization: Bearer <passcode>`
or the session cookie. `401 {"error":"unauthorized"}`, `429 {"error":"limit","detail":"..."}`,
`400 {"error":"invalid","detail":"..."}`, `413 {"error":"too_large","detail":"..."}`.

- `GET /api/health` returns `{"ok":true}`.
- `POST /api/unlock` with `{"passcode":"..."}` sets the session cookie. `DELETE /api/unlock` clears it.
- `POST /api/replies` returns `text/event-stream`. Each event is `event: <name>\ndata: <one line of JSON>\n\n`.
  `reply` carries `{"index":0..3,"emoji":"...","text":"..."}` (0 up, 1 right, 2 down, 3 left),
  then `done` with `{}`, or `error` with `{"message":"..."}`. Each index is sent at most once and
  a reply, once sent, does not change. Fewer than four replies before `done` is possible.
- `POST /api/intent` returns `{"decision":"speak"|"hold","confidence":0..1,"reason":"..."}`.
  `events[].t` is milliseconds relative to the confirming pinch, which is the pinch at `t=0`
  (the pinch nearest 0, within 250 ms, is taken; one is added if none is there). Events from
  6000 ms before it to 600 ms after it are used. A client should wait about 350 ms after the
  pinch, keep recording, and include what arrived: input straight after the pinch counts
  against the pick, and a trace with any is never answered by the quick rule check alone.
  The `X-QuickTalk-Guard-Source` header says where the decision came from:
  `precheck`, `model`, `fallback` or `mock`.

## Layout

- `src/app/api/*/route.ts`: the routes.
- `src/lib/guard.ts`: deterministic pre-check and fallback for the intent guard (pure).
- `src/lib/replyParser.ts`: incremental parser for the reply stream (pure).
- `src/lib/validate.ts`: request schemas and size limits.
- `src/lib/server/`: Claude calls, auth, limits, counter store, mock mode.
- `src/lib/client/`, `src/components/`: the web prototype.
- `tests/`: vitest.
