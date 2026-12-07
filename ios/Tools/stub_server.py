#!/usr/bin/env python3
"""A stand-in for the QuickTalk server, for running the app in the simulator
without the real one. It follows the same API contract but makes nothing up
with a model: replies are canned and the intent guard is a simple rule.

    python3 Tools/stub_server.py [port] [--intent-delay SECONDS] [--fail-more]

    port            default 3111
    --intent-delay  how long /api/intent takes to answer (default 0.3), to
                    stand in for the real server's model call
    --fail-more     answer a request for more replies with 429

Then launch a debug build with:  -apiBase http://localhost:3111 -passcode stub
"""

import argparse
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PASSCODE = "stub"

REPLIES = [
    {"emoji": "👍", "text": "I'm good, thanks."},
    {"emoji": "👋", "text": "Hi! It's nice to see you."},
    {"emoji": "🤔", "text": "Can you say that again?"},
    {"emoji": "⏳", "text": "Give me a minute, please."},
]
MORE = [
    {"emoji": "😊", "text": "I'm happy today."},
    {"emoji": "😴", "text": "I'm a bit tired."},
    {"emoji": "❓", "text": "What do you mean?"},
    {"emoji": "🙅", "text": "I don't want to talk right now."},
]


def judge(events):
    """Hold when five or more gestures came in the two seconds before the pinch."""
    recent = [e for e in events if -2000 <= e.get("t", 0) < 0]
    if len(recent) >= 5:
        return {"decision": "hold", "confidence": 0.9,
                "reason": "Many fast gestures in different directions came just before the pinch."}
    return {"decision": "speak", "confidence": 0.9,
            "reason": "The gestures before the pinch were calm."}


def utf16(text):
    return len(text.encode("utf-16-le")) // 2


def problem(body):
    """The real server's size limits on /api/replies. Returns what is wrong, or None."""
    heard = body.get("heard")
    persona = body.get("persona") or {}
    if not isinstance(heard, str) or not heard.strip() or utf16(heard) > 600:
        return "heard: must be 1 to 600 characters"
    if not isinstance(persona.get("name"), str) or not 1 <= utf16(persona["name"].strip()) <= 60:
        return "persona.name: must be 1 to 60 characters"
    if not isinstance(persona.get("about"), str) or utf16(persona["about"]) > 1500:
        return "persona.about: must be at most 1500 characters"
    if len(body.get("history") or []) > 8:
        return "history: at most 8 turns"
    avoid = body.get("avoid") or []
    if len(avoid) > 12 or any(utf16(text) > 200 for text in avoid):
        return "avoid: at most 12 items of at most 200 characters"
    return None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def send_json(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/api/health":
            self.send_json(200, {"ok": True})
        else:
            self.send_json(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(length) or b"{}")
        if self.headers.get("Authorization") != f"Bearer {PASSCODE}":
            return self.send_json(401, {"error": "unauthorized"})

        if self.path == "/api/replies":
            print("replies:", json.dumps({k: body.get(k) for k in ("heard", "history", "avoid")}), flush=True)
            wrong = problem(body)
            if wrong:
                print("replies: 400", wrong, flush=True)
                return self.send_json(400, {"error": "invalid", "detail": wrong})
            if OPTIONS.fail_more and body.get("avoid"):
                print("replies: 429", flush=True)
                return self.send_json(429, {"error": "limit", "detail": "too many requests; slow down"})
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            avoid = body.get("avoid") or []
            replies = MORE if avoid else REPLIES
            if len(avoid) > 4:
                # Asked for more again: a different set each time, as the real server gives.
                replies = [{**reply, "text": f"{reply['text']} (set {len(avoid) // 4 + 1})"} for reply in MORE]
            # Out of order and spaced out, the way a model finishes them.
            for index in (1, 0, 3, 2):
                time.sleep(0.4)
                event = {"index": index, **replies[index]}
                self.wfile.write(f"event: reply\ndata: {json.dumps(event)}\n\n".encode())
                self.wfile.flush()
            self.wfile.write(b"event: done\ndata: {}\n\n")
            self.wfile.flush()
        elif self.path == "/api/intent":
            verdict = judge(body.get("events", []))
            print("intent:", json.dumps({"highlighted": body.get("highlighted"),
                                          "events": body.get("events"), "verdict": verdict}), flush=True)
            time.sleep(OPTIONS.intent_delay)
            try:
                self.send_json(200, verdict)
            except OSError:
                print("intent: the app stopped waiting", flush=True)
        else:
            self.send_json(404, {"error": "not found"})

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="A stand-in for the QuickTalk server.")
    parser.add_argument("port", nargs="?", type=int, default=3111)
    parser.add_argument("--intent-delay", type=float, default=0.3, metavar="SECONDS")
    parser.add_argument("--fail-more", action="store_true")
    OPTIONS = parser.parse_args()
    print(f"QuickTalk stub server on http://localhost:{OPTIONS.port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", OPTIONS.port), Handler).serve_forever()
