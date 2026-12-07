import Foundation

/// Keeps the last few seconds of gesture input so the intent guard can see how
/// a pick was made, not only what was picked.
public struct GestureRecorder: Sendable {
    public let window: TimeInterval
    public let capacity: Int

    // A fixed-size ring: `start` is the oldest entry, `count` entries are live.
    private var ring: [Entry?]
    private var start = 0
    private var count = 0

    private struct Entry: Sendable {
        var time: TimeInterval
        var gesture: HandGesture
    }

    public init(window: TimeInterval = 6, capacity: Int = 96) {
        self.window = window
        self.capacity = max(capacity, 1)
        ring = Array(repeating: nil, count: max(capacity, 1))
    }

    public var isEmpty: Bool { count == 0 }

    /// Records a gesture at `time` (seconds on a monotonic clock).
    public mutating func record(_ gesture: HandGesture, at time: TimeInterval) {
        prune(before: time - window)
        if count == capacity {
            start = (start + 1) % capacity
            count -= 1
        }
        ring[(start + count) % capacity] = Entry(time: time, gesture: gesture)
        count += 1
    }

    public mutating func clear() {
        ring = Array(repeating: nil, count: capacity)
        start = 0
        count = 0
    }

    /// The events inside the window, oldest first, timed in milliseconds
    /// relative to `time`. An event recorded at `time` has t = 0.
    public func trace(endingAt time: TimeInterval) -> [GestureEvent] {
        var events: [GestureEvent] = []
        for offset in 0..<count {
            guard let entry = ring[(start + offset) % capacity] else { continue }
            guard entry.time >= time - window, entry.time <= time else { continue }
            let milliseconds = ((entry.time - time) * 1000).rounded()
            events.append(GestureEvent(t: milliseconds == 0 ? 0 : milliseconds, gesture: entry.gesture))
        }
        return events
    }

    private mutating func prune(before cutoff: TimeInterval) {
        while count > 0, let oldest = ring[start], oldest.time < cutoff {
            ring[start] = nil
            start = (start + 1) % capacity
            count -= 1
        }
    }
}
