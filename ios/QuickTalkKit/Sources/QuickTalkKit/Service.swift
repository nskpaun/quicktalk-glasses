import Foundation

/// Body of POST /api/replies.
public struct RepliesRequest: Encodable, Equatable, Sendable {
    public var heard: String
    public var persona: Persona
    /// Most recent last, at most 8.
    public var history: [Exchange]
    /// Replies already offered for this utterance, when asking for more.
    public var avoid: [String]?

    public init(heard: String, persona: Persona, history: [Exchange], avoid: [String]? = nil) {
        self.heard = heard
        self.persona = persona
        self.history = history
        self.avoid = avoid
    }
}

/// Body of POST /api/intent.
public struct IntentRequest: Encodable, Equatable, Sendable {
    public var heard: String
    /// The four slots as shown; nil where a reply had not arrived yet.
    public var replies: [Reply?]
    public var highlighted: Int
    /// The last seconds of input, ending with the confirming pinch at t = 0.
    public var events: [GestureEvent]
    public var history: [Exchange]

    public init(heard: String, replies: [Reply?], highlighted: Int, events: [GestureEvent], history: [Exchange]) {
        self.heard = heard
        self.replies = replies
        self.highlighted = highlighted
        self.events = events
        self.history = history
    }
}

public enum ReplyEvent: Equatable, Sendable {
    case reply(index: Int, Reply)
    case done
}

public enum ServiceError: Error, Equatable, Sendable {
    case unauthorized
    case limit(String)
    /// The server would not take the request as sent; the text says what was wrong with it.
    case rejected(String)
    case server(status: Int)
    /// The reply stream reported a failure of its own.
    case stream(String)
    case badResponse
}

/// The two server calls the conversation needs.
public protocol QuickTalkService: Sendable {
    func replies(_ request: RepliesRequest) -> AsyncThrowingStream<ReplyEvent, any Error>
    func intent(_ request: IntentRequest) async throws -> IntentVerdict
}

/// The network underneath `APIClient`, so tests can replace it.
public protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
    func stream(_ request: URLRequest) async throws -> (AsyncThrowingStream<Data, any Error>, HTTPURLResponse)
}

public struct APIClient: QuickTalkService {
    private let baseURL: URL
    private let passcode: String
    private let transport: any HTTPTransport

    public init(baseURL: URL, passcode: String, transport: any HTTPTransport = URLSessionTransport()) {
        self.baseURL = baseURL
        self.passcode = passcode
        self.transport = transport
    }

    public func replies(_ request: RepliesRequest) -> AsyncThrowingStream<ReplyEvent, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var urlRequest = try makeRequest(path: "api/replies", body: request, timeout: 30)
                    urlRequest.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    let (chunks, response) = try await transport.stream(urlRequest)
                    guard response.statusCode == 200 else {
                        var body = Data()
                        for try await chunk in chunks where body.count < 4096 { body.append(chunk) }
                        throw Self.error(status: response.statusCode, body: body)
                    }
                    var parser = ServerEventParser()
                    for try await chunk in chunks {
                        for event in parser.feed(chunk) {
                            switch event.name {
                            case "reply":
                                let wire = try Self.decode(WireReply.self, from: Data(event.data.utf8))
                                guard (0..<4).contains(wire.index) else { continue }
                                continuation.yield(.reply(index: wire.index, Reply(emoji: wire.emoji, text: wire.text)))
                            case "done":
                                continuation.yield(.done)
                                continuation.finish()
                                return
                            case "error":
                                let wire = try? Self.decode(WireFailure.self, from: Data(event.data.utf8))
                                throw ServiceError.stream(wire?.message ?? "The reply stream failed.")
                            default:
                                break
                            }
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    public func intent(_ request: IntentRequest) async throws -> IntentVerdict {
        // Longer than the conversation waits for a decision (`Timing.guardTimeout`),
        // so that wait, not this one, decides when to stop.
        let urlRequest = try makeRequest(path: "api/intent", body: request, timeout: 20)
        let (data, response) = try await transport.send(urlRequest)
        guard response.statusCode == 200 else {
            throw Self.error(status: response.statusCode, body: data)
        }
        let wire = try Self.decode(WireVerdict.self, from: data)
        guard let decision = IntentVerdict.Decision(rawValue: wire.decision) else {
            throw ServiceError.badResponse
        }
        return IntentVerdict(decision: decision, confidence: wire.confidence, reason: wire.reason, source: .server)
    }

    public func health() async -> Bool {
        var request = URLRequest(url: baseURL.appending(path: "api/health"))
        request.timeoutInterval = 5
        guard let (_, response) = try? await transport.send(request) else { return false }
        return response.statusCode == 200
    }

    private func makeRequest(path: String, body: some Encodable, timeout: TimeInterval) throws -> URLRequest {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = "POST"
        request.timeoutInterval = timeout
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(passcode)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    private static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw ServiceError.badResponse
        }
    }

    private static func error(status: Int, body: Data) -> ServiceError {
        switch status {
        case 401:
            return .unauthorized
        case 429:
            return .limit(detail(in: body))
        case 400, 413:
            return .rejected(detail(in: body))
        default:
            return .server(status: status)
        }
    }

    private static func detail(in body: Data) -> String {
        (try? JSONDecoder().decode(WireProblem.self, from: body))?.detail ?? ""
    }

    private struct WireReply: Decodable {
        var index: Int
        var emoji: String
        var text: String
    }

    private struct WireFailure: Decodable {
        var message: String
    }

    private struct WireProblem: Decodable {
        var detail: String?
    }

    private struct WireVerdict: Decodable {
        var decision: String
        var confidence: Double
        var reason: String
    }
}

/// `HTTPTransport` on URLSession. Stream responses are delivered a line at a time.
public struct URLSessionTransport: HTTPTransport {
    private let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
    }

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw ServiceError.badResponse }
        return (data, http)
    }

    public func stream(_ request: URLRequest) async throws -> (AsyncThrowingStream<Data, any Error>, HTTPURLResponse) {
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw ServiceError.badResponse }
        let chunks = AsyncThrowingStream<Data, any Error> { continuation in
            let task = Task {
                do {
                    // URLSession's own line splitter drops blank lines, which
                    // event streams need, so lines are cut here instead.
                    var line = Data()
                    for try await byte in bytes {
                        line.append(byte)
                        if byte == 0x0A {
                            continuation.yield(line)
                            line.removeAll(keepingCapacity: true)
                        }
                    }
                    if !line.isEmpty { continuation.yield(line) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
        return (chunks, http)
    }
}
