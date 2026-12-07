import Foundation

/// One message from a text/event-stream response.
public struct ServerEvent: Equatable, Sendable {
    public var name: String
    public var data: String

    public init(name: String, data: String) {
        self.name = name
        self.data = data
    }
}

/// Incremental parser for text/event-stream. Feed it bytes as they arrive; it
/// returns each message once its terminating blank line has been seen.
public struct ServerEventParser: Sendable {
    private var line: [UInt8] = []
    private var name = ""
    private var data: [String] = []
    private var lastWasCarriageReturn = false

    public init() {}

    public mutating func feed(_ bytes: some Sequence<UInt8>) -> [ServerEvent] {
        var events: [ServerEvent] = []
        for byte in bytes {
            switch byte {
            case 0x0D:
                if let event = endLine() { events.append(event) }
                lastWasCarriageReturn = true
            case 0x0A:
                // The line feed of a CRLF pair ends the same line the CR did.
                if lastWasCarriageReturn {
                    lastWasCarriageReturn = false
                } else if let event = endLine() {
                    events.append(event)
                }
            default:
                lastWasCarriageReturn = false
                line.append(byte)
            }
        }
        return events
    }

    private mutating func endLine() -> ServerEvent? {
        let text = String(decoding: line, as: UTF8.self)
        line.removeAll(keepingCapacity: true)

        if text.isEmpty {
            defer {
                name = ""
                data = []
            }
            guard !data.isEmpty || !name.isEmpty else { return nil }
            return ServerEvent(name: name.isEmpty ? "message" : name, data: data.joined(separator: "\n"))
        }
        if text.hasPrefix(":") { return nil }

        let field: Substring
        var value: Substring
        if let colon = text.firstIndex(of: ":") {
            field = text[..<colon]
            value = text[text.index(after: colon)...]
            if value.hasPrefix(" ") { value = value.dropFirst() }
        } else {
            field = text[...]
            value = ""
        }
        switch field {
        case "event": name = String(value)
        case "data": data.append(String(value))
        default: break
        }
        return nil
    }
}
