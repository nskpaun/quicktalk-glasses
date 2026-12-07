# QuickTalk for iPhone

The phone half of QuickTalk Glasses. It hears the conversation partner, asks the
server for four replies in the wearer's voice, shows them on Meta Ray-Ban Display
glasses at fixed up, right, down and left positions, and speaks the one the wearer
picks. Before it speaks, the intent guard looks at how the pick was made. If the
gestures look unintended, nothing is said: the glasses show a calm hold screen, the
replies stay where they are, and the wearer can pick again once input has been
quiet for a moment.

## The intent guard on the phone

A pinch on a highlighted reply sends the pick to the server's `/api/intent` with the
gestures made since these replies appeared (six seconds at most). While the phone
waits, any further gesture means the wearer had not finished, so the pick is never
spoken as it stood: back takes it back, a swipe to another reply moves the
highlight (that reply needs its own pinch), and anything else is held.

The phone waits up to 13 seconds for the server: one full server-side model call
(12 seconds) plus the network. If the server fails or does not answer in that
time, the phone decides alone. It cannot tell whether the reply fits the question,
so it speaks only a plainly steady pick (the same narrow rule the server uses to
answer without its model) and holds everything else. After a hold the gesture
trace starts fresh, so one steady swipe and pinch is always spoken, with or
without the server.

## Layout

- `QuickTalkKit/` is a Swift package with no UIKit or glasses dependencies: the
  conversation state machine, the gesture recorder, the API client, the on-phone
  fallback for the intent guard, and the model of what the glasses show.
- `QuickTalk/` is the app: speech recognition, speech output, the link to the
  glasses, the partner-facing screen and settings.
- `Tools/stub_server.py` is a stand-in server for the simulator. It follows the
  API contract with canned replies and a simple rule for the guard.

## Setup

1. Copy `Secrets.example.xcconfig` to `Secrets.xcconfig` and fill in the server
   address and passcode. The file is ignored by git. Without it the app builds and
   says on launch that it is not set up.
2. `xcodegen generate` writes `QuickTalk.xcodeproj`, which is not committed.
3. Open the project, or build from the command line:

```sh
xcodebuild -project QuickTalk.xcodeproj -scheme QuickTalk \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' \
  -derivedDataPath build/DerivedData build
```

The passcode is built into the app's Info.plist. That is acceptable for a
prototype handed to a few people; it is not a way to ship a secret.

## Tests

```sh
cd QuickTalkKit && swift test
```

The tests drive the conversation with a fake server, clock, listener and voice.

## Gestures

| Gesture | Meaning |
| --- | --- |
| Swipe up, right, down, left | Highlight the reply at that position |
| Pinch | Say the highlighted reply (after the intent guard agrees) |
| Back | Drop these replies and listen again. While a pick is being checked: take the pick back |
| Pinch and turn the wrist | Ask for four different replies. If none come, the earlier four are put back |

## Running in the simulator

The simulator has no partner and no glasses, so debug builds can simulate both.
Turn on **Simulated glasses** in Settings, or pass launch arguments:

| Argument | Effect |
| --- | --- |
| `-simGlasses YES` | Pair mock glasses at launch |
| `-noMic YES` | Never open the microphone |
| `-autostart YES` | Start the conversation at launch |
| `-heard "Hi Luke, how are you?"` | Start, and treat this as what the partner said |
| `-gestures "right,wait:1,pinch"` | Then make these gestures |
| `-apiBase http://localhost:3000` | Use this server instead of the configured one |
| `-passcode something` | Use this passcode instead of the configured one |
| `-showSettings YES` | Open Settings at launch |

Gesture commands are `up`, `right`, `down`, `left`, `pinch`, `back`, `cw`, `ccw`,
`fidget` and `wait:<seconds>`, separated by commas. `fidget` is a fast burst of
contradictory swipes ending in a pinch.

With simulated glasses on, the phone shows a debug panel: the mock glasses'
display, a d-pad, a Fidget button, and a field for typing what the partner says.
Gestures from the panel and from scripts go through the mock glasses, so they
reach the app the way real ones do.

The same commands are available as links while the app is running:

```
quicktalkcloud://debug/start
quicktalkcloud://debug/pause
quicktalkcloud://debug/heard?text=Tell%20me%20about%20yourself
quicktalkcloud://debug/gestures?do=down,wait:1,pinch
quicktalkcloud://debug/fidget
```

Plain HTTP is allowed to `localhost` in debug builds only. Release builds have no
transport exception, no debug commands and no mock glasses.

The stub server takes options for trying the less common paths:

```sh
# The guard takes 6 seconds, like a slow model call. Its answer is still used.
python3 Tools/stub_server.py 3113 --intent-delay 6
# The guard never answers in time. A steady pick is spoken after 13 seconds; an unsteady one is held.
python3 Tools/stub_server.py 3112 --intent-delay 20
# Asking for more replies gets a 429. The earlier replies come back.
python3 Tools/stub_server.py 3114 --fail-more
```

It also applies the real server's size limits to `/api/replies` and answers 400
when a request is over them.

### The two demo journeys against the stub server

```sh
python3 Tools/stub_server.py 3111 &
APP=build/DerivedData/Build/Products/Debug-iphonesimulator/QuickTalk.app
xcrun simctl install booted "$APP"

# Sally greets Luke; he picks a reply and it is spoken.
xcrun simctl launch booted com.natesapps.quicktalkcloud \
  -apiBase http://localhost:3111 -passcode stub \
  -heard "Hi Luke, how are you?" -gestures "wait:1,right,wait:1,pinch"

# An interview question makes Luke fidget; the pick is held. Once he is calm,
# a deliberate pick is spoken.
xcrun simctl launch --terminate-running-process booted com.natesapps.quicktalkcloud \
  -apiBase http://localhost:3111 -passcode stub \
  -heard "Why do you want this job?" -gestures "wait:1,fidget,wait:4,down,wait:1.2,pinch"
```

## Real glasses

Settings > Connect glasses opens the Meta AI app to register QuickTalk (Developer
Mode needs no Wearables Developer Center credentials; `META_APP_ID` and
`META_CLIENT_TOKEN` in `Config.xcconfig` are for when there are some). The toolkit's
analytics and crash reports are opted out in Info.plist.

Not yet tried on hardware: the wrist-turn step size in `GlassesLink.swift` was
chosen with the mock glasses and may need tuning on a real Neural Band.

Not yet measured: how long the deployed `/api/intent` takes when it asks its
model. The 13 second wait (`Conversation.Timing.guardTimeout`) comes from the
server's own 12 second limit, not from timings.

Not yet tried with speech: the simulator used so far has speech recognition
turned off, so `SpeechListener` has only been exercised up to the permission
check. In particular, treating the recognizer's "no speech detected" error
(code 1110) as an ordinary pause is an assumption about that code, not something
seen in a run. If it is wrong the listener still recovers, because it retries
after every failed run instead of giving up.
