import Foundation
import Testing
@testable import QuickTalkKit

/// Canned HTTP responses, and a record of what was asked.
final class FakeTransport: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var seen: [URLRequest] = []
    var status = 200
    var body = Data()
    var chunks: [String] = []

    var requests: [URLRequest] { lock.withLock { seen } }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lock.withLock { seen.append(request) }
        return (body, response(for: request))
    }

    func stream(_ request: URLRequest) async throws -> (AsyncThrowingStream<Data, any Error>, HTTPURLResponse) {
        lock.withLock { seen.append(request) }
        let chunks = self.chunks
        let stream = AsyncThrowingStream<Data, any Error> { continuation in
            for chunk in chunks { continuation.yield(Data(chunk.utf8)) }
            continuation.finish()
        }
        return (stream, response(for: request))
    }

    private func response(for request: URLRequest) -> HTTPURLResponse {
        HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
    }
}

@Suite struct ServiceTests {
    let transport = FakeTransport()
    var client: APIClient {
        APIClient(baseURL: URL(string: "https://example.test")!, passcode: "open-sesame", transport: transport)
    }

    private func json(_ request: URLRequest) throws -> [String: Any] {
        let body = try #require(request.httpBody)
        return try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
    }

    private func collect(_ stream: AsyncThrowingStream<ReplyEvent, any Error>) async throws -> [ReplyEvent] {
        var events: [ReplyEvent] = []
        for try await event in stream { events.append(event) }
        return events
    }

    @Test func repliesRequestMatchesTheContract() async throws {
        transport.chunks = ["event: done\ndata: {}\n\n"]
        let request = RepliesRequest(
            heard: "Hi Luke",
            persona: Persona(name: "Luke", about: "Likes trains."),
            history: [Exchange(heard: "Hello", said: "Hi."), Exchange(heard: "Tea?", said: nil)],
            avoid: ["Yes please."]
        )
        _ = try await collect(client.replies(request))

        let sent = try #require(transport.requests.first)
        #expect(sent.url?.absoluteString == "https://example.test/api/replies")
        #expect(sent.httpMethod == "POST")
        #expect(sent.value(forHTTPHeaderField: "Authorization") == "Bearer open-sesame")
        #expect(sent.value(forHTTPHeaderField: "Content-Type") == "application/json")

        let body = try json(sent)
        #expect(body["heard"] as? String == "Hi Luke")
        #expect(body["persona"] as? [String: String] == ["name": "Luke", "about": "Likes trains."])
        #expect(body["avoid"] as? [String] == ["Yes please."])
        let history = try #require(body["history"] as? [[String: Any]])
        #expect(history.count == 2)
        #expect(history[0]["said"] as? String == "Hi.")
        // Nothing said is an explicit null, not a missing key.
        #expect(history[1]["said"] is NSNull)
    }

    @Test func avoidIsLeftOutWhenThereIsNothingToAvoid() async throws {
        transport.chunks = ["event: done\ndata: {}\n\n"]
        _ = try await collect(client.replies(RepliesRequest(heard: "Hi", persona: .luke, history: [])))
        let body = try json(#require(transport.requests.first))
        #expect(body["avoid"] == nil)
    }

    @Test func repliesArriveInStreamOrder() async throws {
        // Chunk boundaries fall in the middle of lines and events.
        transport.chunks = [
            "event: reply\ndata: {\"index\":2,\"emoji\":\"😴\",",
            "\"text\":\"I'm tired.\"}\n\nevent: reply\n",
            "data: {\"index\":0,\"emoji\":\"👍\",\"text\":\"Yes.\"}\n\n",
            "event: done\ndata: {}\n\n",
        ]
        let events = try await collect(client.replies(RepliesRequest(heard: "Hi", persona: .luke, history: [])))
        #expect(events == [
            .reply(index: 2, Reply(emoji: "😴", text: "I'm tired.")),
            .reply(index: 0, Reply(emoji: "👍", text: "Yes.")),
            .done,
        ])
    }

    @Test func streamErrorEventIsThrown() async throws {
        transport.chunks = [
            "event: reply\ndata: {\"index\":0,\"emoji\":\"👍\",\"text\":\"Yes.\"}\n\n",
            "event: error\ndata: {\"message\":\"model unavailable\"}\n\n",
        ]
        var events: [ReplyEvent] = []
        await #expect(throws: ServiceError.stream("model unavailable")) {
            for try await event in client.replies(RepliesRequest(heard: "Hi", persona: .luke, history: [])) {
                events.append(event)
            }
        }
        #expect(events == [.reply(index: 0, Reply(emoji: "👍", text: "Yes."))])
    }

    @Test func unauthorizedAndLimitAreReported() async throws {
        transport.status = 401
        transport.chunks = ["{\"error\":\"unauthorized\"}"]
        await #expect(throws: ServiceError.unauthorized) {
            _ = try await collect(client.replies(RepliesRequest(heard: "Hi", persona: .luke, history: [])))
        }

        transport.status = 429
        transport.body = Data("{\"error\":\"limit\",\"detail\":\"daily spend cap reached\"}".utf8)
        let request = IntentRequest(heard: "Hi", replies: [nil, nil, nil, nil], highlighted: 0, events: [], history: [])
        await #expect(throws: ServiceError.limit("daily spend cap reached")) {
            _ = try await client.intent(request)
        }
    }

    @Test func aRejectedRequestSaysWhy() async throws {
        transport.status = 400
        transport.chunks = ["{\"error\":\"invalid\",\"detail\":\"avoid: Too big: expected array to have <=12 items\"}"]
        await #expect(throws: ServiceError.rejected("avoid: Too big: expected array to have <=12 items")) {
            _ = try await collect(client.replies(RepliesRequest(heard: "Hi", persona: .luke, history: [])))
        }
    }

    @Test func textIsCutToWhatTheServerAccepts() {
        #expect(ServerLimits.clip("short", to: 10) == "short")
        #expect(ServerLimits.clip("one two three", to: 7) == "one two")
        #expect(ServerLimits.clip("one two three", to: 5, keepEnd: true) == "three")
        // The server counts UTF-16 units, and an emoji is more than one.
        #expect(ServerLimits.clip("ab👍🏽cd", to: 5) == "ab")
        #expect(ServerLimits.clip("ab👍🏽cd", to: 5, keepEnd: true) == "cd")

        let long = Persona(name: String(repeating: "n", count: 80), about: String(repeating: "a", count: 2000))
        #expect(long.clipped.name.count == 60)
        #expect(long.clipped.about.count == 1500)
        #expect(Persona.luke.clipped == .luke)
    }

    @Test func intentRequestMatchesTheContract() async throws {
        transport.body = Data("{\"decision\":\"hold\",\"confidence\":0.82,\"reason\":\"Fast, contradictory swipes.\"}".utf8)
        let request = IntentRequest(
            heard: "Why do you want this job?",
            replies: [Reply(emoji: "👍", text: "I like helping."), nil, nil, nil],
            highlighted: 0,
            events: [
                GestureEvent(t: -420, gesture: .swipe(.up)),
                GestureEvent(t: -300, gesture: .turn(clockwise: false)),
                GestureEvent(t: 0, gesture: .pinch),
            ],
            history: []
        )
        let verdict = try await client.intent(request)
        #expect(verdict == IntentVerdict(decision: .hold, confidence: 0.82, reason: "Fast, contradictory swipes.", source: .server))

        let sent = try #require(transport.requests.first)
        #expect(sent.url?.absoluteString == "https://example.test/api/intent")
        #expect(sent.value(forHTTPHeaderField: "Authorization") == "Bearer open-sesame")
        let body = try json(sent)
        #expect(body["highlighted"] as? Int == 0)
        let replies = try #require(body["replies"] as? [Any])
        #expect(replies.count == 4)
        #expect((replies[0] as? [String: String])?["text"] == "I like helping.")
        #expect(replies[1] is NSNull)
        let events = try #require(body["events"] as? [[String: Any]])
        #expect(events.map { $0["type"] as? String } == ["swipe", "turn", "pinch"])
        #expect(events.map { $0["t"] as? Double } == [-420, -300, 0])
        #expect(events[0]["direction"] as? String == "up")
        #expect(events[1]["direction"] as? String == "ccw")
        #expect(events[2]["direction"] is NSNull)
    }

    @Test func unknownDecisionIsRejected() async throws {
        transport.body = Data("{\"decision\":\"maybe\",\"confidence\":0.5,\"reason\":\"?\"}".utf8)
        let request = IntentRequest(heard: "Hi", replies: [nil, nil, nil, nil], highlighted: 0, events: [], history: [])
        await #expect(throws: ServiceError.badResponse) {
            _ = try await client.intent(request)
        }
    }
}

@Suite struct ServerEventParserTests {
    @Test func parsesEventsAcrossChunksAndLineEndings() {
        var parser = ServerEventParser()
        var events = parser.feed(Array(": keep-alive\r\nevent: reply\r\ndata: one\r\n".utf8))
        #expect(events.isEmpty)
        events = parser.feed(Array("\r\ndata: two\ndata: three\n\n\nevent: done\ndata:{}\n".utf8))
        #expect(events == [
            ServerEvent(name: "reply", data: "one"),
            ServerEvent(name: "message", data: "two\nthree"),
        ])
        events = parser.feed(Array("\n".utf8))
        #expect(events == [ServerEvent(name: "done", data: "{}")])
    }
}
