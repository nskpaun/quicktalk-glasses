import Foundation

/// A reply position on the glasses. The raw value is the reply index in the API.
public enum Direction: Int, CaseIterable, Sendable {
    case up = 0, right, down, left

    public var name: String {
        switch self {
        case .up: "up"
        case .right: "right"
        case .down: "down"
        case .left: "left"
        }
    }

    public var opposite: Direction {
        switch self {
        case .up: .down
        case .right: .left
        case .down: .up
        case .left: .right
        }
    }
}

/// Who the wearer is. The server writes replies in this person's voice.
public struct Persona: Codable, Equatable, Sendable {
    public var name: String
    public var about: String

    public init(name: String, about: String) {
        self.name = name
        self.about = about
    }

    public static let luke = Persona(
        name: "Luke",
        about: "Luke is 35. He has Down syndrome and autism and lives with his Mom and Dad. "
            + "He is friendly and likes short, plain sentences. He can get overstimulated, "
            + "and when that happens he may fidget and lose fine motor control for a while."
    )

    /// This persona, cut to the sizes the server accepts.
    public var clipped: Persona {
        Persona(
            name: ServerLimits.clip(name, to: ServerLimits.personaName),
            about: ServerLimits.clip(about, to: ServerLimits.personaAbout)
        )
    }
}

/// Sizes the server accepts. It answers anything longer with a 400, so text is
/// cut to fit before it is sent.
public enum ServerLimits {
    public static let heard = 600
    public static let personaName = 60
    public static let personaAbout = 1500
    public static let replyText = 200
    /// How many earlier replies a request for more may list.
    public static let avoid = 12

    /// `text` cut to `limit`, dropping whole characters from the end, or from
    /// the start when `keepEnd` is set. The server counts UTF-16 units, so
    /// this does too.
    public static func clip(_ text: String, to limit: Int, keepEnd: Bool = false) -> String {
        guard text.utf16.count > limit else { return text }
        // No character is shorter than one unit, so this is never too short a start.
        var result = keepEnd ? String(text.suffix(limit)) : String(text.prefix(limit))
        while result.utf16.count > limit {
            if keepEnd { result.removeFirst() } else { result.removeLast() }
        }
        return result
    }
}

public struct Reply: Codable, Equatable, Sendable {
    public var emoji: String
    public var text: String

    public init(emoji: String, text: String) {
        self.emoji = emoji
        self.text = text
    }
}

/// One past turn: what the partner said and what the wearer answered, if anything.
public struct Exchange: Codable, Equatable, Sendable {
    public var heard: String
    public var said: String?

    public init(heard: String, said: String?) {
        self.heard = heard
        self.said = said
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(heard, forKey: .heard)
        // The API expects an explicit null when nothing was said.
        try container.encode(said, forKey: .said)
    }
}

/// One input from the glasses or the wristband.
public enum HandGesture: Equatable, Sendable {
    case swipe(Direction)
    case turn(clockwise: Bool)
    case pinch
    case back
}

/// A gesture as it is sent to the intent guard. `t` is in milliseconds relative
/// to the confirming pinch; earlier events are negative.
public struct GestureEvent: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case swipe, turn, pinch, back
    }

    public var t: Double
    public var type: Kind
    public var direction: String?

    public init(t: Double, type: Kind, direction: String?) {
        self.t = t
        self.type = type
        self.direction = direction
    }

    public init(t: Double, gesture: HandGesture) {
        self.t = t
        switch gesture {
        case .swipe(let direction):
            type = .swipe
            self.direction = direction.name
        case .turn(let clockwise):
            type = .turn
            direction = clockwise ? "cw" : "ccw"
        case .pinch:
            type = .pinch
            direction = nil
        case .back:
            type = .back
            direction = nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(t, forKey: .t)
        try container.encode(type, forKey: .type)
        try container.encode(direction, forKey: .direction)
    }
}

/// What the intent guard decided about a pick.
public struct IntentVerdict: Equatable, Sendable {
    public enum Decision: String, Codable, Sendable {
        case speak, hold
    }

    public enum Source: Sendable {
        case server
        /// The on-phone heuristic, used when the server did not answer in time.
        case local
    }

    public var decision: Decision
    public var confidence: Double
    public var reason: String
    public var source: Source

    public init(decision: Decision, confidence: Double, reason: String, source: Source) {
        self.decision = decision
        self.confidence = min(max(confidence, 0), 1)
        self.reason = reason
        self.source = source
    }
}
