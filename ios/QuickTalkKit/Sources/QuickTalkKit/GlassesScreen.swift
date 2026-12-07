import Foundation

/// What the glasses should show. The app turns this into pixels; nothing here
/// knows about the display toolkit.
public struct GlassesScreen: Equatable, Sendable {
    public enum Mode: Equatable, Sendable {
        case paused
        case listening
        /// Replies are being offered. Slots fill in as they arrive.
        case choosing
        /// A pick was confirmed and the intent guard is looking at it.
        case checking
        /// The guard held a pick. Nothing was spoken.
        case hold
        case speaking
    }

    public var mode: Mode
    /// A word or two for the centre of the display.
    public var title: String
    /// What was heard, or what is being said.
    public var detail: String?
    /// Four replies in up, right, down, left order; empty when none are shown.
    public var slots: [Reply?]
    public var highlighted: Direction?
    public var hint: String?

    public init(
        mode: Mode,
        title: String,
        detail: String? = nil,
        slots: [Reply?] = [],
        highlighted: Direction? = nil,
        hint: String? = nil
    ) {
        self.mode = mode
        self.title = title
        self.detail = detail
        self.slots = slots
        self.highlighted = highlighted
        self.hint = hint
    }

    public func reply(at direction: Direction) -> Reply? {
        slots.indices.contains(direction.rawValue) ? slots[direction.rawValue] : nil
    }
}

extension Conversation {
    public var screen: GlassesScreen {
        switch phase {
        case .off:
            GlassesScreen(mode: .paused, title: "Paused")
        case .listening:
            GlassesScreen(
                mode: .listening,
                title: hearingProblem == nil ? "Listening" : "Not listening",
                detail: heardDraft.isEmpty ? nil : heardDraft
            )
        case .findingReplies:
            GlassesScreen(mode: .choosing, title: "Finding replies", detail: heard, slots: replies, highlighted: highlighted)
        case .choosing:
            GlassesScreen(
                mode: .choosing,
                title: highlighted == nil ? "Swipe to choose" : "Pinch to say it",
                detail: heard,
                slots: replies,
                highlighted: highlighted,
                hint: canAskForMore ? "Turn for more" : nil
            )
        case .checkingIntent:
            GlassesScreen(mode: .checking, title: "One moment", detail: heard, slots: replies, highlighted: highlighted)
        case .hold:
            // The replies stay where they were so the wearer can pick again.
            GlassesScreen(
                mode: .hold,
                title: "Hold",
                detail: "Nothing was said. Take your time.",
                slots: replies,
                highlighted: nil,
                hint: "Choose again when you are ready"
            )
        case .speaking:
            GlassesScreen(mode: .speaking, title: "Saying", detail: spoken)
        }
    }
}
