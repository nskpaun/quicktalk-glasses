# QuickTalk Glasses

A prototype AAC (augmentative and alternative communication) device for people who cannot
speak and have limited fine motor control.

A conversation partner speaks to the wearer's phone. Claude writes four short replies in the
wearer's own voice, and they appear on Meta Ray-Ban Display glasses at up, right, down and
left. The wearer swipes with the Meta Neural Band to highlight one and pinches to say it; the
phone speaks it aloud.

Before anything is spoken, an **intent guard** looks at how the pick was made. If the gestures
look unintended (fidgeting, overstimulation, a burst of contradictory input), QuickTalk does
not speak for the wearer. It shows a calm hold screen, keeps the replies, and accepts a new
pick once input is steady again.

## Demo video

[Watch the demo video](https://quicktalk-glasses.vercel.app/quicktalk-demo.mp4) (1.5 minutes).

## Try it

**Web prototype:** https://quicktalk-glasses.vercel.app

It asks for a passcode, which is shared separately. You play Luke: the page shows the room and the person in front of him through his glasses, with the
display in the right lens and a d-pad that stands in for the wrist band.

1. Press **Start**. Sally speaks; four replies written by Claude appear on the glasses.
2. Press an arrow key to highlight a reply, then Enter to pinch. The reply is spoken and the
   next line of the scene follows (Sally first, then a job interviewer).
3. While replies are showing, your hand may start to fidget on its own: the d-pad buttons light
   up at random and the highlight jumps around. If a pinch lands during it, the pick is held
   and nothing is spoken. "What the guard saw" shows the reason.
4. When it settles, make one steady pick. It is spoken.

Fidgets arrive at random, 30 seconds apart on average. Add `?fidget=8` to the address to make
them come every 8 seconds on average.

**iPhone app:** see [ios/README.md](ios/README.md). It runs in the iOS Simulator with
simulated glasses, or on a phone paired with Meta Ray-Ban Display glasses in Developer Mode.

## How it works

```
partner speaks ─▶ phone transcribes on device ─▶ POST /api/replies ─▶ Claude writes four replies
                                                                      (streamed one at a time)
glasses show replies ◀─ phone
wearer swipes and pinches ─▶ phone records the last 6 s of gestures
                           ─▶ POST /api/intent ─▶ speak or hold, with a reason
phone speaks the reply, or the glasses show the hold screen
```

- **Replies** are written by Claude as the wearer, from a short description of who they are and
  the recent conversation. Only text leaves the phone; audio is transcribed on the device.
- **The intent guard** answers in two steps. A plainly steady pick (one swipe, one pinch, no
  extra movement) is approved by a rule with no model call. Anything else goes to Claude with
  the gesture trace and the conversation, so it can weigh both how the pick was made and
  whether the reply fits what was asked.
- **If the guard cannot be reached**, the phone decides alone and speaks only a plainly steady
  pick.

## Repository

| Folder | What it is |
| --- | --- |
| [`web/`](web/) | Next.js project: the QuickTalk API and the web prototype. Deployed on Vercel. |
| [`ios/`](ios/) | The iPhone app (SwiftUI, Meta Wearables Device Access Toolkit 1.1.0). |

Each folder's README covers setup, tests and the API contract.

## Access and cost protection

- Every model-backed route needs the passcode: typed on the web page, built into the iPhone app
  from a config file that is not committed.
- Repeated wrong passcodes lock that address out for a while.
- Requests are rate limited and size limited, output is capped, and a daily token budget stops
  model calls when it is spent.
- This deployment keeps those counters in memory per server instance, so the rate limit and
  daily budget are approximate. The passcode is the real gate. `web/README.md` explains how to
  make the counters global with Upstash Redis.

## What has and has not been tested

- Tested: the server's unit tests, the app's unit tests, both demo journeys on the iOS Simulator
  against the live server with real Claude replies, and the live API with curl.
- Not tested: real glasses and Neural Band, and live speech recognition on a phone (the
  simulator has it turned off; the journeys were driven with scripted partner lines).
- The prototype uses gesture events as the guard's only signal. Raw motion data from the band
  is not part of it.
