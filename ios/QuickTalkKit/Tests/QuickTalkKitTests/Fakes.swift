import Foundation
@testable import QuickTalkKit

/// A clock that only moves when a test says so.
final class ManualClock: Timekeeper, @unchecked Sendable {
    private let lock = NSLock()
    private var time: TimeInterval = 100
    private var sleepers: [UUID: (deadline: TimeInterval, continuation: CheckedContinuation<Void, any Error>)] = [:]

    var now: TimeInterval { lock.withLock { time } }
    var sleeperCount: Int { lock.withLock { sleepers.count } }

    func sleep(for seconds: TimeInterval) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                lock.lock()
                if Task.isCancelled {
                    lock.unlock()
                    continuation.resume(throwing: CancellationError())
                } else {
                    sleepers[id] = (time + seconds, continuation)
                    lock.unlock()
                }
            }
        } onCancel: {
            let sleeper = lock.withLock { sleepers.removeValue(forKey: id) }
            sleeper?.continuation.resume(throwing: CancellationError())
        }
    }

    /// Moves time forward and wakes every sleeper whose time has come.
    func advance(by seconds: TimeInterval) {
        let due = lock.withLock {
            time += seconds
            let ready = sleepers.filter { $0.value.deadline <= time }
            for id in ready.keys { sleepers[id] = nil }
            return Array(ready.values)
        }
        for sleeper in due { sleeper.continuation.resume() }
    }
}

/// A server whose answers the test controls.
final class FakeService: QuickTalkService, @unchecked Sendable {
    private let lock = NSLock()
    private var repliesRequestsStore: [RepliesRequest] = []
    private var intentRequestsStore: [IntentRequest] = []
    private var streams: [AsyncThrowingStream<ReplyEvent, any Error>.Continuation] = []
    private var intentAnswer: @Sendable (IntentRequest) async throws -> IntentVerdict = { _ in
        IntentVerdict(decision: .speak, confidence: 0.9, reason: "Calm pick.", source: .server)
    }

    var repliesRequests: [RepliesRequest] { lock.withLock { repliesRequestsStore } }
    var intentRequests: [IntentRequest] { lock.withLock { intentRequestsStore } }

    func replies(_ request: RepliesRequest) -> AsyncThrowingStream<ReplyEvent, any Error> {
        let (stream, continuation) = AsyncThrowingStream<ReplyEvent, any Error>.makeStream()
        lock.withLock {
            repliesRequestsStore.append(request)
            streams.append(continuation)
        }
        return stream
    }

    func intent(_ request: IntentRequest) async throws -> IntentVerdict {
        let answer = lock.withLock {
            intentRequestsStore.append(request)
            return intentAnswer
        }
        return try await answer(request)
    }

    /// Sends an event on the most recent reply stream.
    func send(_ event: ReplyEvent) {
        let stream = lock.withLock { streams.last }
        stream?.yield(event)
        if event == .done { stream?.finish() }
    }

    func sendAll(_ replies: [Reply]) {
        for (index, reply) in replies.enumerated() { send(.reply(index: index, reply)) }
        send(.done)
    }

    func failReplies(_ error: any Error) {
        lock.withLock { streams.last }?.finish(throwing: error)
    }

    func answerIntent(_ answer: @escaping @Sendable (IntentRequest) async throws -> IntentVerdict) {
        lock.withLock { intentAnswer = answer }
    }
}

@MainActor
final class FakeListener: PartnerListener {
    private(set) var running = false
    private(set) var starts = 0

    func start() {
        running = true
        starts += 1
    }

    func stop() {
        running = false
    }
}

@MainActor
final class FakeSpeech: SpeechOutput {
    private(set) var said: [String] = []
    private(set) var speaking = false
    private var waiting: CheckedContinuation<Void, Never>?

    func speak(_ text: String) async {
        said.append(text)
        speaking = true
        await withCheckedContinuation { waiting = $0 }
        speaking = false
    }

    func stop() {
        finish()
    }

    /// The phone finished saying the text.
    func finish() {
        waiting?.resume()
        waiting = nil
    }
}

/// Holds a fake server's answer back until the test lets it go.
actor Gate {
    private var isOpen = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    func open() {
        isOpen = true
        for continuation in waiting { continuation.resume() }
        waiting = []
    }
}

struct Timeout: Error {}

/// Waits, in real time, for work on other tasks to reach a state.
@MainActor
func until(_ what: String = "", _ condition: @MainActor () -> Bool) async throws {
    for _ in 0..<2000 {
        if condition() { return }
        try await Task.sleep(for: .milliseconds(1))
    }
    throw Timeout()
}

let sampleReplies = [
    Reply(emoji: "👍", text: "I'm good, thanks."),
    Reply(emoji: "👋", text: "Hi Sally. How are you?"),
    Reply(emoji: "😴", text: "I'm a bit tired today."),
    Reply(emoji: "⏳", text: "Give me a minute."),
]
