import Foundation
import Observation

/// Hears the conversation partner. The implementation reports what it hears
/// back through `Conversation.heardPartial` and `Conversation.heardFinal`.
@MainActor
public protocol PartnerListener: AnyObject {
    func start()
    func stop()
}

/// Speaks for the wearer.
@MainActor
public protocol SpeechOutput: AnyObject {
    /// Returns when the text has been spoken, or speaking was stopped.
    func speak(_ text: String) async
    func stop()
}

/// One conversation: listen to the partner, offer four replies, let the wearer
/// pick one, check the pick with the intent guard, and speak it.
@MainActor
@Observable
public final class Conversation {
    public enum Phase: Equatable, Sendable {
        case off
        case listening
        /// Waiting for the first reply.
        case findingReplies
        case choosing
        /// A pick was confirmed and is with the intent guard.
        case checkingIntent
        /// The guard held the pick. Nothing is spoken until input is calm again.
        case hold
        case speaking
    }

    public struct Timing: Sendable {
        /// How long the partner must be silent before their words are answered.
        public var silence: TimeInterval = 1.2
        /// How long to wait for the server's intent decision. A steady pick is
        /// answered at once; anything else goes to the server's model call,
        /// which the server gives 12 seconds. This is that plus the network.
        public var guardTimeout: TimeInterval = 13
        /// How long input must stay quiet before a hold ends.
        public var calm: TimeInterval = 1.5
        /// Minimum time between two requests for more replies.
        public var moreRepliesGap: TimeInterval = 1.0

        public init() {}
    }

    public static let historyLimit = 8

    public private(set) var phase: Phase = .off
    /// What the partner is saying right now, while listening.
    public private(set) var heardDraft = ""
    /// The partner's words that the current replies answer.
    public private(set) var heard = ""
    /// Four slots in up, right, down, left order.
    public private(set) var replies: [Reply?] = Array(repeating: nil, count: 4)
    public private(set) var highlighted: Direction?
    /// The text being spoken.
    public private(set) var spoken: String?
    /// The guard's last decision, for a caregiver to read.
    public private(set) var lastVerdict: IntentVerdict?
    /// A problem the person holding the phone should know about.
    public private(set) var notice: String?
    /// Why the partner cannot be heard right now, if they cannot.
    public private(set) var hearingProblem: String?
    public private(set) var history: [Exchange] = []
    public var persona: Persona

    /// Called after every state change, so the glasses can be redrawn.
    @ObservationIgnored public var onChange: (() -> Void)?

    @ObservationIgnored private let service: any QuickTalkService
    @ObservationIgnored private let clock: any Timekeeper
    @ObservationIgnored private let speech: any SpeechOutput
    @ObservationIgnored private let listener: any PartnerListener
    @ObservationIgnored private let timing: Timing

    @ObservationIgnored private var recorder = GestureRecorder()
    /// Replies already shown for this utterance, most recent last.
    @ObservationIgnored private var offered: [String] = []
    /// The set that was showing when more replies were asked for, kept until
    /// the first reply of the new set arrives.
    @ObservationIgnored private var earlier: [Reply?]?
    @ObservationIgnored private var repliesFinished = false
    @ObservationIgnored private var lastMoreRequest: TimeInterval?

    @ObservationIgnored private var silenceTask: Task<Void, Never>?
    @ObservationIgnored private var repliesTask: Task<Void, Never>?
    @ObservationIgnored private var guardTask: Task<Void, Never>?
    @ObservationIgnored private var calmTask: Task<Void, Never>?
    @ObservationIgnored private var speechTask: Task<Void, Never>?

    public init(
        persona: Persona,
        service: any QuickTalkService,
        listener: any PartnerListener,
        speech: any SpeechOutput,
        clock: any Timekeeper = SystemTimekeeper(),
        timing: Timing = Timing()
    ) {
        self.persona = persona
        self.service = service
        self.listener = listener
        self.speech = speech
        self.clock = clock
        self.timing = timing
    }

    /// True once every reply for this utterance has arrived, so asking for a
    /// different set makes sense.
    public var canAskForMore: Bool {
        phase == .choosing && repliesFinished
    }

    // MARK: - Lifecycle

    public func start() {
        guard phase == .off else { return }
        notice = nil
        listen()
    }

    /// Stops everything. Used when the app goes to the background.
    public func stop() {
        guard phase != .off else { return }
        cancelTasks()
        listener.stop()
        speech.stop()
        recorder.clear()
        clearTurn()
        phase = .off
        changed()
    }

    public func forgetHistory() {
        history = []
    }

    // MARK: - The partner

    /// The partner's words so far. They are answered once they stop changing.
    public func heardPartial(_ text: String) {
        guard phase == .listening else { return }
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text != heardDraft else { return }
        heardDraft = text
        notice = nil
        hearingProblem = nil
        silenceTask?.cancel()
        silenceTask = Task { [weak self, clock, timing] in
            guard (try? await clock.sleep(for: timing.silence)) != nil else { return }
            guard let self, self.phase == .listening, self.heardDraft == text else { return }
            self.answer(text)
        }
        changed()
    }

    /// The partner finished speaking.
    public func heardFinal(_ text: String) {
        guard phase == .listening else { return }
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        hearingProblem = nil
        answer(text)
    }

    /// The listener cannot hear the partner, for example because permission
    /// was denied or speech recognition keeps stopping.
    public func listenerFailed(_ message: String) {
        guard phase == .listening else { return }
        hearingProblem = message
        changed()
    }

    /// The listener can hear again.
    public func listenerRecovered() {
        guard hearingProblem != nil else { return }
        hearingProblem = nil
        changed()
    }

    // MARK: - The wearer

    public func input(_ gesture: HandGesture) {
        guard phase != .off else { return }
        let now = clock.now
        recorder.record(gesture, at: now)

        switch phase {
        case .off, .listening:
            break
        case .findingReplies, .choosing:
            choose(gesture, at: now)
        case .checkingIntent:
            interrupt(with: gesture)
        case .hold:
            // Still moving: the calm period starts again.
            waitForCalm()
        case .speaking:
            if gesture == .back { speech.stop() }
        }
    }

    private func choose(_ gesture: HandGesture, at now: TimeInterval) {
        switch gesture {
        case .swipe(let direction):
            guard highlighted != direction else { return }
            highlighted = direction
            changed()
        case .pinch:
            guard let highlighted, let reply = replies[highlighted.rawValue] else { return }
            check(reply, at: highlighted, pinchedAt: now)
        case .turn:
            guard canAskForMore else { return }
            if let lastMoreRequest, now - lastMoreRequest < timing.moreRepliesGap { return }
            lastMoreRequest = now
            requestReplies()
        case .back:
            remember(Exchange(heard: heard, said: nil))
            listen()
        }
    }

    // MARK: - Steps

    private func listen() {
        cancelTasks()
        clearTurn()
        phase = .listening
        listener.start()
        changed()
    }

    private func answer(_ text: String) {
        silenceTask?.cancel()
        listener.stop()
        // A long stretch of speech is cut to what the server accepts. The end
        // is kept because that is what the wearer is being asked.
        heard = ServerLimits.clip(text, to: ServerLimits.heard, keepEnd: true)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        heardDraft = ""
        offered = []
        lastMoreRequest = nil
        requestReplies()
    }

    private func requestReplies() {
        repliesTask?.cancel()
        // If this request brings nothing, the set on screen now is put back.
        earlier = replies.contains { $0 != nil } ? replies : nil
        replies = Array(repeating: nil, count: 4)
        highlighted = nil
        repliesFinished = false
        notice = nil
        // Gestures made before this set of replies say nothing about a pick from it.
        recorder.clear()
        phase = .findingReplies
        changed()

        let request = RepliesRequest(
            heard: heard,
            persona: persona.clipped,
            history: history,
            avoid: offered.isEmpty ? nil : offered
        )
        repliesTask = Task { [weak self, service] in
            do {
                for try await event in service.replies(request) {
                    guard let self, !Task.isCancelled else { return }
                    self.received(event)
                }
                guard let self, !Task.isCancelled else { return }
                self.repliesEnded(with: nil)
            } catch {
                guard let self, !Task.isCancelled else { return }
                self.repliesEnded(with: error)
            }
        }
    }

    private func received(_ event: ReplyEvent) {
        switch event {
        case .reply(let index, let reply):
            guard replies.indices.contains(index) else { return }
            replies[index] = reply
            earlier = nil
            remember(offered: reply.text)
            // A pick may already be with the guard; only the slot changes then.
            if phase == .findingReplies { phase = .choosing }
        case .done:
            repliesFinished = true
        }
        changed()
    }

    private func repliesEnded(with error: (any Error)?) {
        repliesFinished = true
        if replies.allSatisfy({ $0 == nil }) {
            let message = Self.describe(error)
            if let earlier {
                // Asking for more brought nothing. The wearer keeps the replies they had.
                replies = earlier
                self.earlier = nil
                phase = .choosing
            } else {
                // Nothing to offer. Listen again.
                listen()
            }
            // Say why on the phone.
            notice = message
        } else if error != nil {
            notice = "Some replies did not arrive."
        }
        changed()
    }

    private func check(_ reply: Reply, at direction: Direction, pinchedAt now: TimeInterval) {
        phase = .checkingIntent
        changed()

        let request = IntentRequest(
            heard: heard,
            replies: replies,
            highlighted: direction.rawValue,
            events: recorder.trace(endingAt: now),
            history: history
        )
        guardTask = Task { [weak self, service, clock, timing] in
            let verdict = await IntentGuard.verdict(
                for: request,
                service: service,
                clock: clock,
                timeout: timing.guardTimeout
            )
            guard let self, !Task.isCancelled, self.phase == .checkingIntent else { return }
            self.decided(verdict, for: reply)
        }
    }

    /// Input while a pick is with the guard means the wearer had not finished,
    /// so the pick is never spoken as it stood.
    private func interrupt(with gesture: HandGesture) {
        guardTask?.cancel()
        guardTask = nil
        switch gesture {
        case .back:
            // The wearer took the pick back.
            highlighted = nil
            phase = .choosing
            changed()
        case .swipe(let direction) where direction != highlighted:
            // The wearer moved to another reply. That one needs its own pinch.
            highlighted = direction
            phase = .choosing
            changed()
        case .swipe, .pinch, .turn:
            lastVerdict = IntentVerdict(
                decision: .hold,
                confidence: 0.7,
                reason: "More gestures came right after the pick, so it was not spoken.",
                source: .local
            )
            hold()
        }
    }

    private func decided(_ verdict: IntentVerdict, for reply: Reply) {
        lastVerdict = verdict
        switch verdict.decision {
        case .speak: say(reply)
        case .hold: hold()
        }
    }

    private func say(_ reply: Reply) {
        repliesTask?.cancel()
        phase = .speaking
        spoken = reply.text
        remember(Exchange(heard: heard, said: reply.text))
        changed()
        speechTask = Task { [weak self, speech] in
            await speech.speak(reply.text)
            guard let self, !Task.isCancelled, self.phase == .speaking else { return }
            self.listen()
        }
    }

    private func hold() {
        phase = .hold
        highlighted = nil
        changed()
        waitForCalm()
    }

    private func waitForCalm() {
        calmTask?.cancel()
        calmTask = Task { [weak self, clock, timing] in
            guard (try? await clock.sleep(for: timing.calm)) != nil else { return }
            guard let self, !Task.isCancelled, self.phase == .hold else { return }
            // The next pick is judged on its own, not on the input that was held.
            self.recorder.clear()
            self.phase = .choosing
            self.changed()
        }
    }

    // MARK: - Helpers

    private func remember(offered text: String) {
        // The server takes a short list of replies to avoid, so only the most recent are kept.
        let text = ServerLimits.clip(text, to: ServerLimits.replyText)
        offered.removeAll { $0 == text }
        offered.append(text)
        if offered.count > ServerLimits.avoid {
            offered.removeFirst(offered.count - ServerLimits.avoid)
        }
    }

    private func remember(_ exchange: Exchange) {
        history.append(exchange)
        if history.count > Self.historyLimit {
            history.removeFirst(history.count - Self.historyLimit)
        }
    }

    private func clearTurn() {
        heard = ""
        heardDraft = ""
        replies = Array(repeating: nil, count: 4)
        highlighted = nil
        spoken = nil
        offered = []
        earlier = nil
        repliesFinished = false
        lastMoreRequest = nil
        hearingProblem = nil
    }

    private func cancelTasks() {
        for task in [silenceTask, repliesTask, guardTask, calmTask, speechTask] { task?.cancel() }
        silenceTask = nil
        repliesTask = nil
        guardTask = nil
        calmTask = nil
        speechTask = nil
    }

    private func changed() {
        onChange?()
    }

    private static func describe(_ error: (any Error)?) -> String {
        switch error as? ServiceError {
        case .unauthorized:
            "The server did not accept the passcode."
        case .limit(let detail):
            detail.isEmpty ? "The server is at its limit. Try again later." : "The server is at its limit: \(detail)"
        case .rejected(let detail):
            detail.isEmpty ? "The server did not accept the request." : "The server did not accept the request: \(detail)"
        case .stream(let message):
            "Replies failed: \(message)"
        default:
            error == nil ? "The server sent no replies." : "Could not get replies. Check the connection."
        }
    }
}
