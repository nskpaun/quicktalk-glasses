import Foundation

/// Time, so tests can control it.
public protocol Timekeeper: Sendable {
    /// Seconds on a monotonic clock.
    var now: TimeInterval { get }
    func sleep(for seconds: TimeInterval) async throws
}

public struct SystemTimekeeper: Timekeeper {
    public init() {}

    public var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    public func sleep(for seconds: TimeInterval) async throws {
        try await Task.sleep(for: .seconds(seconds))
    }
}

/// Decides whether a confirmed pick should be spoken.
public enum IntentGuard {
    /// Asks the server. If the call fails or takes longer than `timeout`, the
    /// phone decides alone with `local`.
    public static func verdict(
        for request: IntentRequest,
        service: any QuickTalkService,
        clock: any Timekeeper,
        timeout: TimeInterval
    ) async -> IntentVerdict {
        let answer = await withTaskGroup(of: IntentVerdict?.self) { group in
            group.addTask { try? await service.intent(request) }
            group.addTask {
                try? await clock.sleep(for: timeout)
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
        return answer ?? local(events: request.events)
    }

    /// The decision when the server gave none. The phone sees only the gesture
    /// trace and cannot tell whether the reply fits what was asked, so it
    /// speaks only a pick that was plainly steady and holds everything else.
    /// A hold costs the wearer one more try: the trace starts fresh after it,
    /// so a steady pick then is spoken.
    public static func local(events: [GestureEvent]) -> IntentVerdict {
        if let sign = erraticSign(in: events) { return hold(sign) }
        guard isCalm(events) else {
            return hold("The server did not answer and the gestures were not clearly steady, so nothing was said.")
        }
        return IntentVerdict(
            decision: .speak,
            confidence: 0.8,
            reason: "One steady choice with no extra movement.",
            source: .local
        )
    }

    /// The same narrow rule the server uses to answer without its model: a few
    /// well-spaced inputs, one pinch, nothing contradictory in the six seconds
    /// before it.
    static func isCalm(_ events: [GestureEvent]) -> Bool {
        let events = events.filter { $0.t >= -6000 }.sorted { $0.t < $1.t }
        // The confirming pinch is the only pinch, and nothing came after it.
        guard events.count <= 4, events.filter({ $0.type == .pinch }).count == 1,
              events.last?.type == .pinch else { return false }

        // Two inputs almost on top of each other.
        if zip(events, events.dropFirst()).contains(where: { $1.t - $0.t < 200 }) { return false }
        // More than three inputs inside any one second.
        for (index, event) in events.enumerated() {
            if events[index...].prefix(while: { $0.t - event.t <= 1000 }).count > 3 { return false }
        }

        let swipes = events.filter { $0.type == .swipe }
        // A swipe one way and straight back the other.
        let reversed = zip(swipes, swipes.dropFirst()).contains { previous, next in
            guard next.t - previous.t <= 800, let a = previous.direction, let b = next.direction else { return false }
            return opposite(a, b)
        }
        if reversed { return false }
        // Three different directions in the two seconds before the pinch.
        let pinchedAt = events.last?.t ?? 0
        let recent = Set(swipes.filter { $0.t >= pinchedAt - 2000 }.compactMap(\.direction))
        return recent.count < 3
    }

    /// A plain description of clearly erratic input, or nil if there is none.
    private static func erraticSign(in events: [GestureEvent]) -> String? {
        // Everything before the confirming pinch, within the last three seconds.
        let lead = events.filter { $0.t < 0 && $0.t >= -3000 }

        let earlierPinches = lead.filter { $0.type == .pinch && $0.t >= -2500 }.count
        if earlierPinches >= 2 {
            return "Several pinches came close together, so this may not have been meant."
        }

        // The most events that fall inside any 1.5 second stretch.
        var busiest = 0
        for (index, event) in lead.enumerated() {
            let inStretch = lead[index...].prefix { $0.t - event.t <= 1500 }.count
            busiest = max(busiest, inStretch)
        }
        if busiest >= 5 {
            return "A fast burst of gestures came just before the pick."
        }

        let swipes = lead.filter { $0.type == .swipe }
        var reversals = 0
        for (previous, next) in zip(swipes, swipes.dropFirst()) where next.t - previous.t <= 700 {
            if let a = previous.direction, let b = next.direction, opposite(a, b) { reversals += 1 }
        }
        if reversals >= 2 {
            return "The swipes kept flipping back and forth before the pick."
        }
        return nil
    }

    private static func hold(_ reason: String) -> IntentVerdict {
        IntentVerdict(decision: .hold, confidence: 0.7, reason: reason, source: .local)
    }

    private static func opposite(_ a: String, _ b: String) -> Bool {
        switch (a, b) {
        case ("up", "down"), ("down", "up"), ("left", "right"), ("right", "left"): true
        default: false
        }
    }
}
