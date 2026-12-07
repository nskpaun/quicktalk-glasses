import Foundation
import Testing
@testable import QuickTalkKit

@MainActor
struct Harness {
    let clock = ManualClock()
    let service = FakeService()
    let listener = FakeListener()
    let speech = FakeSpeech()
    let conversation: Conversation

    init() {
        conversation = Conversation(
            persona: .luke,
            service: service,
            listener: listener,
            speech: speech,
            clock: clock
        )
    }

    /// Runs a turn up to the point where all four replies are on screen.
    func offer(_ heard: String, replies: [Reply] = sampleReplies) async throws {
        conversation.start()
        let asked = service.repliesRequests.count
        conversation.heardFinal(heard)
        try await until { service.repliesRequests.count == asked + 1 }
        service.sendAll(replies)
        try await until { conversation.canAskForMore }
    }

    /// An erratic burst: quick, contradictory swipes that end in a pinch.
    func fidget() {
        let burst: [HandGesture] = [
            .swipe(.left), .swipe(.right), .swipe(.up), .swipe(.down), .swipe(.left),
            .swipe(.right), .swipe(.down), .swipe(.left), .pinch,
        ]
        for gesture in burst {
            clock.advance(by: 0.09)
            conversation.input(gesture)
        }
    }

    /// The server takes a moment and then agrees to speak.
    func speakAfterAMoment() {
        service.answerIntent { _ in
            try await Task.sleep(for: .milliseconds(50))
            return IntentVerdict(decision: .speak, confidence: 0.8, reason: "Calm.", source: .server)
        }
    }

    func neverAnswerIntent() {
        service.answerIntent { _ in
            try await Task.sleep(for: .seconds(60))
            throw ServiceError.badResponse
        }
    }

    func hold(_ reason: String = "The gestures were fast and contradictory.") {
        service.answerIntent { _ in
            IntentVerdict(decision: .hold, confidence: 0.9, reason: reason, source: .server)
        }
    }
}

@MainActor
@Suite struct ConversationTests {
    @Test func greetingIsHeardAnsweredAndSpoken() async throws {
        let h = Harness()
        let conversation = h.conversation
        #expect(conversation.phase == .off)

        conversation.start()
        #expect(conversation.phase == .listening)
        #expect(h.listener.running)

        conversation.heardFinal("Hi Luke, how are you?")
        #expect(conversation.phase == .findingReplies)
        #expect(!h.listener.running)
        try await until { h.service.repliesRequests.count == 1 }
        let request = h.service.repliesRequests[0]
        #expect(request.heard == "Hi Luke, how are you?")
        #expect(request.persona == .luke)
        #expect(request.history.isEmpty)
        #expect(request.avoid == nil)

        // Replies appear one at a time, in whatever order they are finished.
        h.service.send(.reply(index: 1, sampleReplies[1]))
        try await until { conversation.phase == .choosing }
        #expect(conversation.replies == [nil, sampleReplies[1], nil, nil])
        for index in [0, 2, 3] { h.service.send(.reply(index: index, sampleReplies[index])) }
        h.service.send(.done)
        try await until { conversation.canAskForMore }
        #expect(conversation.replies == sampleReplies)

        conversation.input(.swipe(.right))
        #expect(conversation.highlighted == .right)
        h.clock.advance(by: 0.8)
        conversation.input(.pinch)
        #expect(conversation.phase == .checkingIntent)

        try await until { conversation.phase == .speaking }
        let intent = try #require(h.service.intentRequests.first)
        #expect(intent.heard == "Hi Luke, how are you?")
        #expect(intent.highlighted == 1)
        #expect(intent.replies == sampleReplies)
        #expect(intent.events == [
            GestureEvent(t: -800, type: .swipe, direction: "right"),
            GestureEvent(t: 0, type: .pinch, direction: nil),
        ])
        try await until { h.speech.said == ["Hi Sally. How are you?"] }
        #expect(conversation.spoken == "Hi Sally. How are you?")
        #expect(conversation.history == [Exchange(heard: "Hi Luke, how are you?", said: "Hi Sally. How are you?")])

        h.speech.finish()
        try await until { conversation.phase == .listening }
        #expect(h.listener.running)
        #expect(conversation.replies == [nil, nil, nil, nil])
    }

    @Test func fidgetingIsHeldAndACalmPickIsSpoken() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Why do you want this job?")

        h.hold()
        h.fidget()
        #expect(conversation.phase == .checkingIntent)
        try await until { conversation.phase == .hold }

        // Nothing was spoken, and the replies are still there.
        #expect(h.speech.said.isEmpty)
        #expect(conversation.history.isEmpty)
        #expect(conversation.replies == sampleReplies)
        #expect(conversation.highlighted == nil)
        #expect(conversation.lastVerdict?.decision == .hold)
        #expect(conversation.screen.mode == .hold)
        #expect(conversation.screen.slots == sampleReplies)
        let held = try #require(h.service.intentRequests.first)
        #expect(held.events.count > 5)
        #expect(held.events.last == GestureEvent(t: 0, type: .pinch, direction: nil))

        // Input during the hold is not acted on and restarts the calm period.
        try await until { h.clock.sleeperCount == 1 }
        h.clock.advance(by: 1.0)
        conversation.input(.swipe(.up))
        conversation.input(.pinch)
        #expect(conversation.phase == .hold)
        #expect(conversation.highlighted == nil)
        try await until { h.clock.sleeperCount == 1 }
        h.clock.advance(by: 1.0)
        try await Task.sleep(for: .milliseconds(20))
        #expect(conversation.phase == .hold)

        h.clock.advance(by: 0.5)
        try await until { conversation.phase == .choosing }
        #expect(conversation.replies == sampleReplies)
        #expect(h.service.intentRequests.count == 1)

        // A deliberate pick after the hold is judged on its own.
        h.service.answerIntent { _ in
            IntentVerdict(decision: .speak, confidence: 0.9, reason: "One calm swipe, then a pinch.", source: .server)
        }
        h.clock.advance(by: 2)
        conversation.input(.swipe(.down))
        h.clock.advance(by: 0.7)
        conversation.input(.pinch)
        try await until { h.speech.said == ["I'm a bit tired today."] }
        #expect(h.service.intentRequests.last?.events == [
            GestureEvent(t: -700, type: .swipe, direction: "down"),
            GestureEvent(t: 0, type: .pinch, direction: nil),
        ])
        #expect(conversation.phase == .speaking)
    }

    @Test func aSteadyPickIsSpokenWhenTheGuardNeverAnswers() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Hi Luke")
        h.neverAnswerIntent()

        conversation.input(.swipe(.up))
        h.clock.advance(by: 0.6)
        conversation.input(.pinch)
        try await until { h.clock.sleeperCount == 1 }
        // The server's model call can take most of this long.
        h.clock.advance(by: 12.9)
        try await Task.sleep(for: .milliseconds(20))
        #expect(conversation.phase == .checkingIntent)

        h.clock.advance(by: 0.1)
        try await until { conversation.phase == .speaking }
        #expect(conversation.lastVerdict?.source == .local)
        #expect(h.speech.said == ["I'm good, thanks."])
    }

    @Test func anUnsteadyPickIsHeldWhenTheGuardNeverAnswers() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Why do you want this job?")
        h.neverAnswerIntent()

        // Not a burst, but not one steady choice either.
        for gesture in [HandGesture.swipe(.left), .swipe(.right), .swipe(.up)] {
            conversation.input(gesture)
            h.clock.advance(by: 0.4)
        }
        conversation.input(.pinch)
        try await until { h.clock.sleeperCount == 1 }
        h.clock.advance(by: 13)
        try await until { conversation.phase == .hold }
        #expect(conversation.lastVerdict?.source == .local)
        #expect(h.speech.said.isEmpty)
        #expect(conversation.replies == sampleReplies)

        // After the hold, one steady pick is spoken even though the server is still silent.
        try await until { h.clock.sleeperCount == 1 }
        h.clock.advance(by: 1.5)
        try await until { conversation.phase == .choosing }
        conversation.input(.swipe(.down))
        h.clock.advance(by: 0.8)
        conversation.input(.pinch)
        try await until { h.clock.sleeperCount == 1 }
        h.clock.advance(by: 13)
        try await until { h.speech.said == ["I'm a bit tired today."] }
    }

    @Test func aServerHoldThatArrivesLateIsStillUsed() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Why do you want this job?")
        let release = Gate()
        h.service.answerIntent { _ in
            await release.wait()
            return IntentVerdict(decision: .hold, confidence: 0.8, reason: "That reply does not fit the question.", source: .server)
        }

        conversation.input(.swipe(.left))
        h.clock.advance(by: 0.4)
        conversation.input(.swipe(.up))
        h.clock.advance(by: 0.5)
        conversation.input(.pinch)
        try await until { h.clock.sleeperCount == 1 }
        // Longer than the old 2.5 second limit, shorter than the server's own.
        h.clock.advance(by: 8)
        try await Task.sleep(for: .milliseconds(20))
        #expect(conversation.phase == .checkingIntent)

        await release.open()
        try await until { conversation.phase == .hold }
        #expect(conversation.lastVerdict?.source == .server)
        #expect(h.speech.said.isEmpty)
    }

    @Test func failedGuardStillHoldsAFidget() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Why do you want this job?")
        h.service.answerIntent { _ in throw ServiceError.server(status: 500) }

        h.fidget()
        try await until { conversation.phase == .hold }
        #expect(conversation.lastVerdict?.source == .local)
        #expect(h.speech.said.isEmpty)
    }

    @Test func backDuringTheCheckTakesThePickBack() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Hi Luke")
        h.speakAfterAMoment()

        conversation.input(.swipe(.up))
        h.clock.advance(by: 0.5)
        conversation.input(.pinch)
        #expect(conversation.phase == .checkingIntent)
        h.clock.advance(by: 0.6)
        conversation.input(.back)

        // The replies are still there, and the guard's answer no longer matters.
        #expect(conversation.phase == .choosing)
        #expect(conversation.highlighted == nil)
        #expect(conversation.replies == sampleReplies)
        try await Task.sleep(for: .milliseconds(120))
        #expect(conversation.phase == .choosing)
        #expect(h.speech.said.isEmpty)
        #expect(conversation.history.isEmpty)
    }

    @Test func swipingToAnotherReplyDuringTheCheckMovesThePick() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Hi Luke")
        h.speakAfterAMoment()

        conversation.input(.swipe(.up))
        h.clock.advance(by: 0.5)
        conversation.input(.pinch)
        h.clock.advance(by: 0.6)
        conversation.input(.swipe(.down))

        #expect(conversation.phase == .choosing)
        #expect(conversation.highlighted == .down)
        try await Task.sleep(for: .milliseconds(120))
        #expect(h.speech.said.isEmpty)

        // The new reply needs its own pinch, and the guard sees how it came about.
        h.clock.advance(by: 0.7)
        conversation.input(.pinch)
        try await until { h.speech.said == ["I'm a bit tired today."] }
        #expect(h.service.intentRequests.last?.events.map(\.type) == [.swipe, .pinch, .swipe, .pinch])
    }

    @Test func anotherPinchDuringTheCheckIsHeld() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Hi Luke")
        h.speakAfterAMoment()

        conversation.input(.swipe(.up))
        h.clock.advance(by: 0.5)
        conversation.input(.pinch)
        h.clock.advance(by: 0.3)
        conversation.input(.pinch)

        #expect(conversation.phase == .hold)
        #expect(conversation.lastVerdict?.decision == .hold)
        #expect(conversation.lastVerdict?.source == .local)
        try await Task.sleep(for: .milliseconds(120))
        #expect(conversation.phase == .hold)
        #expect(h.speech.said.isEmpty)
    }

    @Test func aBurstThatCarriesOnPastThePinchIsNeverSpoken() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Hi Luke")
        h.speakAfterAMoment()

        let burst: [HandGesture] = [
            .swipe(.up), .pinch, .swipe(.left), .pinch, .swipe(.down), .swipe(.right), .pinch, .swipe(.up),
        ]
        for gesture in burst {
            h.clock.advance(by: 0.09)
            conversation.input(gesture)
        }
        try await Task.sleep(for: .milliseconds(120))
        #expect(h.speech.said.isEmpty)
        #expect(conversation.history.isEmpty)
        #expect(conversation.replies == sampleReplies)
    }

    @Test func pinchNeedsAHighlightedReply() async throws {
        let h = Harness()
        let conversation = h.conversation
        conversation.start()
        conversation.heardFinal("Hi Luke")
        try await until { h.service.repliesRequests.count == 1 }
        h.service.send(.reply(index: 0, sampleReplies[0]))
        try await until { conversation.phase == .choosing }

        conversation.input(.pinch)
        #expect(conversation.phase == .choosing)

        // The left reply has not arrived yet.
        conversation.input(.swipe(.left))
        conversation.input(.pinch)
        #expect(conversation.phase == .choosing)
        #expect(h.service.intentRequests.isEmpty)

        conversation.input(.swipe(.up))
        conversation.input(.pinch)
        #expect(conversation.phase == .checkingIntent)
        try await until { h.service.intentRequests.count == 1 }
        #expect(h.service.intentRequests[0].replies == [sampleReplies[0], nil, nil, nil])
    }

    @Test func backDropsTheRepliesAndListensAgain() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Do you want tea?")

        conversation.input(.back)
        #expect(conversation.phase == .listening)
        #expect(h.listener.running)
        #expect(conversation.history == [Exchange(heard: "Do you want tea?", said: nil)])
        #expect(h.speech.said.isEmpty)
    }

    @Test func turnAsksForDifferentReplies() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Do you want tea?")

        conversation.input(.turn(clockwise: true))
        // A turn arrives as several steps; only the first asks.
        conversation.input(.turn(clockwise: true))
        #expect(conversation.phase == .findingReplies)
        try await until { h.service.repliesRequests.count == 2 }
        #expect(h.service.repliesRequests[1].heard == "Do you want tea?")
        #expect(h.service.repliesRequests[1].avoid == sampleReplies.map(\.text))

        let more = [
            Reply(emoji: "🍵", text: "Yes please."),
            Reply(emoji: "🚫", text: "No thank you."),
            Reply(emoji: "🥤", text: "Can I have juice?"),
            Reply(emoji: "🕒", text: "Maybe later."),
        ]
        h.service.sendAll(more)
        try await until { conversation.canAskForMore }
        #expect(conversation.replies == more)
        try await Task.sleep(for: .milliseconds(20))
        #expect(h.service.repliesRequests.count == 2)
    }

    @Test func failedRequestForMoreKeepsTheRepliesThatWereThere() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Do you want tea?")

        conversation.input(.swipe(.up))
        conversation.input(.turn(clockwise: true))
        #expect(conversation.replies == [nil, nil, nil, nil])
        try await until { h.service.repliesRequests.count == 2 }
        h.service.failReplies(ServiceError.limit("too many requests; slow down"))

        try await until { conversation.phase == .choosing }
        #expect(conversation.replies == sampleReplies)
        #expect(conversation.heard == "Do you want tea?")
        #expect(conversation.notice == "The server is at its limit: too many requests; slow down")
        #expect(!h.listener.running)
        #expect(conversation.history.isEmpty)

        // The question can still be answered, and more can be asked for again.
        #expect(conversation.canAskForMore)
        conversation.input(.swipe(.up))
        h.clock.advance(by: 0.8)
        conversation.input(.pinch)
        try await until { h.speech.said == ["I'm good, thanks."] }
    }

    @Test func avoidListStaysWithinWhatTheServerAccepts() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Do you like pizza?")

        for round in 1...5 {
            h.clock.advance(by: 2)
            conversation.input(.turn(clockwise: true))
            try await until { h.service.repliesRequests.count == round + 1 }
            let avoid = try #require(h.service.repliesRequests[round].avoid)
            #expect(avoid.count <= ServerLimits.avoid)
            #expect(Set(avoid).count == avoid.count)
            // One reply is the same every round; it is listed once.
            let set = (0..<4).map { Reply(emoji: "🍕", text: $0 == 0 ? "Yes." : "Round \(round), reply \($0).") }
            h.service.sendAll(set)
            try await until { conversation.canAskForMore }
        }
        // The most recent twelve are kept, oldest first.
        #expect(h.service.repliesRequests[5].avoid == [
            "Round 1, reply 2.", "Round 1, reply 3.",
            "Round 2, reply 1.", "Round 2, reply 2.", "Round 2, reply 3.",
            "Round 3, reply 1.", "Round 3, reply 2.", "Round 3, reply 3.",
            "Yes.",
            "Round 4, reply 1.", "Round 4, reply 2.", "Round 4, reply 3.",
        ])
    }

    @Test func eachSetOfRepliesIsJudgedOnItsOwnGestures() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Hi Luke")
        conversation.input(.swipe(.up))
        h.clock.advance(by: 0.6)
        conversation.input(.pinch)
        try await until { h.speech.speaking }
        // A stray gesture while the phone is talking.
        conversation.input(.swipe(.left))
        h.speech.finish()
        try await until { conversation.phase == .listening }

        // The partner answers at once, well inside the recorder's six seconds.
        h.clock.advance(by: 1)
        try await h.offer("Do you want tea?")
        conversation.input(.swipe(.right))
        h.clock.advance(by: 0.7)
        conversation.input(.pinch)
        try await until { h.service.intentRequests.count == 2 }
        #expect(h.service.intentRequests[1].events == [
            GestureEvent(t: -700, type: .swipe, direction: "right"),
            GestureEvent(t: 0, type: .pinch, direction: nil),
        ])
    }

    @Test func longInputIsCutToWhatTheServerAccepts() async throws {
        let h = Harness()
        let conversation = h.conversation
        conversation.persona = Persona(name: "Luke", about: String(repeating: "He likes trains. ", count: 200))
        conversation.start()
        let rambling = String(repeating: "and another thing ", count: 60) + "so do you want tea?"
        conversation.heardFinal(rambling)
        try await until { h.service.repliesRequests.count == 1 }

        let request = h.service.repliesRequests[0]
        #expect(request.heard.utf16.count <= 600)
        #expect(request.heard.hasSuffix("so do you want tea?"))
        #expect(request.persona.about.utf16.count == 1500)
        #expect(conversation.heard == request.heard)
    }

    @Test func aRejectedRequestSaysWhyOnThePhone() async throws {
        let h = Harness()
        let conversation = h.conversation
        conversation.start()
        conversation.heardFinal("Hi Luke")
        try await until { h.service.repliesRequests.count == 1 }
        h.service.failReplies(ServiceError.rejected("persona.about: Too big"))
        try await until { conversation.phase == .listening }
        #expect(conversation.notice == "The server did not accept the request: persona.about: Too big")
    }

    @Test func aListenerThatCannotHearShowsOnTheScreen() async throws {
        let h = Harness()
        let conversation = h.conversation
        conversation.start()
        #expect(conversation.screen.title == "Listening")

        conversation.listenerFailed("Speech recognition keeps stopping.")
        #expect(conversation.phase == .listening)
        #expect(conversation.hearingProblem == "Speech recognition keeps stopping.")
        #expect(conversation.screen.title == "Not listening")

        conversation.listenerRecovered()
        #expect(conversation.hearingProblem == nil)

        conversation.listenerFailed("Speech recognition keeps stopping.")
        conversation.heardPartial("Hi")
        #expect(conversation.hearingProblem == nil)
        #expect(conversation.screen.title == "Listening")
    }

    @Test func partnerIsAnsweredOnceTheyStopTalking() async throws {
        let h = Harness()
        let conversation = h.conversation
        conversation.start()

        conversation.heardPartial("Hi")
        #expect(conversation.heardDraft == "Hi")
        try await until { h.clock.sleeperCount == 1 }
        h.clock.advance(by: 1.0)
        conversation.heardPartial("Hi Luke")
        try await until { h.clock.sleeperCount == 1 }
        h.clock.advance(by: 1.0)
        try await Task.sleep(for: .milliseconds(20))
        #expect(conversation.phase == .listening)

        h.clock.advance(by: 0.2)
        try await until { conversation.phase == .findingReplies }
        #expect(conversation.heard == "Hi Luke")
        #expect(conversation.heardDraft.isEmpty)
    }

    @Test func wordsHeardWhileChoosingAreIgnored() async throws {
        let h = Harness()
        try await h.offer("Hi Luke")
        h.conversation.heardFinal("Something else")
        #expect(h.conversation.heard == "Hi Luke")
        #expect(h.service.repliesRequests.count == 1)
    }

    @Test func failedRepliesGoBackToListeningWithANotice() async throws {
        let h = Harness()
        let conversation = h.conversation
        conversation.start()
        conversation.heardFinal("Hi Luke")
        try await until { h.service.repliesRequests.count == 1 }

        h.service.failReplies(ServiceError.unauthorized)
        try await until { conversation.phase == .listening }
        #expect(conversation.notice == "The server did not accept the passcode.")
        #expect(h.listener.running)
    }

    @Test func stoppingCancelsTheTurn() async throws {
        let h = Harness()
        let conversation = h.conversation
        try await h.offer("Hi Luke")
        conversation.input(.swipe(.up))
        conversation.input(.pinch)
        try await until { h.speech.speaking }

        conversation.stop()
        #expect(conversation.phase == .off)
        #expect(!h.listener.running)
        #expect(!h.speech.speaking || h.speech.said.count == 1)
        #expect(conversation.replies == [nil, nil, nil, nil])

        conversation.input(.pinch)
        conversation.heardFinal("ignored")
        #expect(conversation.phase == .off)

        conversation.start()
        #expect(conversation.phase == .listening)
        // What was said before the pause is still context for the next turn.
        #expect(conversation.history.count == 1)
    }

    @Test func historyKeepsTheLastEightTurns() async throws {
        let h = Harness()
        let conversation = h.conversation
        conversation.start()
        for turn in 1...10 {
            conversation.heardFinal("Question \(turn)")
            try await until { h.service.repliesRequests.count == turn }
            h.service.sendAll(sampleReplies)
            try await until { conversation.canAskForMore }
            conversation.input(.back)
        }
        #expect(conversation.history.count == 8)
        #expect(conversation.history.first?.heard == "Question 3")
        #expect(conversation.history.last?.heard == "Question 10")
    }

    @Test func screenFollowsThePhase() async throws {
        let h = Harness()
        let conversation = h.conversation
        var redraws = 0
        conversation.onChange = { redraws += 1 }
        #expect(conversation.screen.mode == .paused)

        conversation.start()
        #expect(conversation.screen.mode == .listening)
        conversation.heardFinal("Hi Luke")
        #expect(conversation.screen.mode == .choosing)
        #expect(conversation.screen.slots == [nil, nil, nil, nil])
        #expect(conversation.screen.detail == "Hi Luke")
        try await until { h.service.repliesRequests.count == 1 }
        h.service.sendAll(sampleReplies)
        try await until { conversation.canAskForMore }

        conversation.input(.swipe(.left))
        #expect(conversation.screen.highlighted == .left)
        #expect(conversation.screen.reply(at: .left) == sampleReplies[3])
        conversation.input(.pinch)
        #expect(conversation.screen.mode == .checking)
        try await until { conversation.phase == .speaking }
        #expect(conversation.screen.mode == .speaking)
        #expect(conversation.screen.detail == "Give me a minute.")
        #expect(redraws >= 6)
    }
}
