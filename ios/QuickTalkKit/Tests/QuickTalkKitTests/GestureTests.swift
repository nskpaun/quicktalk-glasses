import Foundation
import Testing
@testable import QuickTalkKit

@Suite struct GestureRecorderTests {
    @Test func traceIsRelativeToThePinch() {
        var recorder = GestureRecorder()
        recorder.record(.swipe(.left), at: 10.0)
        recorder.record(.turn(clockwise: true), at: 10.4)
        recorder.record(.back, at: 10.9)
        recorder.record(.pinch, at: 11.25)

        #expect(recorder.trace(endingAt: 11.25) == [
            GestureEvent(t: -1250, type: .swipe, direction: "left"),
            GestureEvent(t: -850, type: .turn, direction: "cw"),
            GestureEvent(t: -350, type: .back, direction: nil),
            GestureEvent(t: 0, type: .pinch, direction: nil),
        ])
    }

    @Test func onlyTheLastSixSecondsAreKept() {
        var recorder = GestureRecorder()
        recorder.record(.swipe(.up), at: 0)
        recorder.record(.swipe(.right), at: 3)
        recorder.record(.pinch, at: 7)

        #expect(recorder.trace(endingAt: 7).map(\.t) == [-4000, 0])
    }

    @Test func aFullRingDropsTheOldestInput() {
        var recorder = GestureRecorder(window: 6, capacity: 4)
        for step in 0..<10 {
            recorder.record(.swipe(step.isMultiple(of: 2) ? .left : .right), at: Double(step) * 0.1)
        }
        let trace = recorder.trace(endingAt: 0.9)
        #expect(trace.map(\.t) == [-300, -200, -100, 0])
        #expect(trace.map(\.direction) == ["left", "right", "left", "right"])
    }

    @Test func clearForgetsEverything() {
        var recorder = GestureRecorder()
        recorder.record(.pinch, at: 1)
        recorder.clear()
        #expect(recorder.isEmpty)
        #expect(recorder.trace(endingAt: 1).isEmpty)
    }
}

@Suite struct LocalIntentGuardTests {
    private func events(_ steps: [(Double, HandGesture)]) -> [GestureEvent] {
        steps.map { GestureEvent(t: $0.0, gesture: $0.1) }
    }

    @Test func oneCalmSwipeThenPinchIsSpoken() {
        let verdict = IntentGuard.local(events: events([(-900, .swipe(.right)), (0, .pinch)]))
        #expect(verdict.decision == .speak)
        #expect(verdict.source == .local)
    }

    @Test func aPinchOnItsOwnIsSpoken() {
        #expect(IntentGuard.local(events: events([(0, .pinch)])).decision == .speak)
    }

    @Test func changingYourMindSlowlyIsSpoken() {
        let verdict = IntentGuard.local(events: events([
            (-4200, .swipe(.up)), (-2600, .swipe(.down)), (-1100, .swipe(.left)), (0, .pinch),
        ]))
        #expect(verdict.decision == .speak)
    }

    @Test func aBurstIsHeld() {
        let verdict = IntentGuard.local(events: events([
            (-700, .swipe(.up)), (-600, .swipe(.left)), (-480, .swipe(.up)),
            (-350, .turn(clockwise: true)), (-200, .swipe(.right)), (0, .pinch),
        ]))
        #expect(verdict.decision == .hold)
    }

    @Test func repeatedPinchesAreHeld() {
        let verdict = IntentGuard.local(events: events([
            (-1500, .swipe(.up)), (-900, .pinch), (-400, .pinch), (0, .pinch),
        ]))
        #expect(verdict.decision == .hold)
    }

    @Test func swipesThatKeepReversingAreHeld() {
        let verdict = IntentGuard.local(events: events([
            (-1900, .swipe(.left)), (-1400, .swipe(.right)), (-900, .swipe(.left)), (0, .pinch),
        ]))
        #expect(verdict.decision == .hold)
    }

    @Test func threeSpacedSwipesThenPinchIsSpoken() {
        let verdict = IntentGuard.local(events: events([
            (-3000, .swipe(.up)), (-2100, .swipe(.right)), (-900, .swipe(.down)), (0, .pinch),
        ]))
        #expect(verdict.decision == .speak)
    }

    // Without the server nobody can say whether the reply fits the question,
    // so a pick that is neither clearly steady nor clearly erratic is held.
    @Test func anUnsteadyPickIsHeld() {
        let verdict = IntentGuard.local(events: events([
            (-1700, .swipe(.left)), (-1300, .swipe(.right)), (-900, .swipe(.up)), (-450, .pinch), (0, .pinch),
        ]))
        #expect(verdict.decision == .hold)
        #expect(verdict.source == .local)
    }

    @Test func twoPinchesAreHeld() {
        let verdict = IntentGuard.local(events: events([(-2000, .pinch), (-900, .swipe(.up)), (0, .pinch)]))
        #expect(verdict.decision == .hold)
    }

    @Test func aPinchRightOnTopOfASwipeIsHeld() {
        let verdict = IntentGuard.local(events: events([(-150, .swipe(.up)), (0, .pinch)]))
        #expect(verdict.decision == .hold)
    }

    @Test func oneQuickReversalIsHeld() {
        let verdict = IntentGuard.local(events: events([(-1200, .swipe(.left)), (-600, .swipe(.right)), (0, .pinch)]))
        #expect(verdict.decision == .hold)
    }

    @Test func threeDirectionsInTwoSecondsAreHeld() {
        let verdict = IntentGuard.local(events: events([
            (-1900, .swipe(.up)), (-1200, .swipe(.right)), (-500, .swipe(.down)), (0, .pinch),
        ]))
        #expect(verdict.decision == .hold)
    }

    @Test func manyInputsAreHeldEvenWhenSpaced() {
        let verdict = IntentGuard.local(events: events([
            (-5000, .swipe(.up)), (-4000, .swipe(.right)), (-3000, .swipe(.up)), (-1500, .swipe(.right)), (0, .pinch),
        ]))
        #expect(verdict.decision == .hold)
    }

    @Test func inputOlderThanSixSecondsDoesNotCount() {
        let verdict = IntentGuard.local(events: events([
            (-9000, .swipe(.up)), (-8900, .swipe(.down)), (-8800, .pinch), (-800, .swipe(.right)), (0, .pinch),
        ]))
        #expect(verdict.decision == .speak)
    }
}
