import Foundation

private final class ProjectHistoryResponse: URLProtocol, @unchecked Sendable {
    static let count = 1_816
    static let windowSize = 50
    static let origin = "https://project-history.invalid"
    static let thread = "tot-project-bot:fixture"
    static let environment = "fixture-host"
    static let items: [[String: any Sendable]] = (0..<count).map { index in
        let step = index % 8
        let type = step == 0 ? "user_message" : step == 7 ? "assistant_message" : "command_execution"
        return [
            "itemId": "item-\(index)", "position": index, "runId": "run-\(index / 8)",
            "type": type, "createdBy": step == 0 ? "user" : "agent",
            "creationSource": step == 0 ? "server" : "provider", "status": "completed",
            "text": String(repeating: "Synthetic project transcript item \(index). **Activity** and [notes](https://example.invalid).\n",
                           count: step == 7 ? 36 : 6),
        ]
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "project-history.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ key: String) -> String? { query.first { $0.name == key }?.value }
        let range: Range<Int>
        if value("window") == "recent" { range = (Self.count - Self.windowSize)..<Self.count }
        else if let end = value("beforePosition").flatMap(Int.init) { range = max(0, end - Self.windowSize)..<end }
        else if let after = value("afterPosition").flatMap(Int.init) {
            range = (after + 1)..<min(after + 1 + Self.windowSize, Self.count)
        } else { range = 0..<0 }
        let authorized = request.url?.path == "/api/agent" &&
            request.value(forHTTPHeaderField: "Authorization") == "Bearer synthetic" &&
            value("threadId") == Self.thread && value("environmentId") == Self.environment
        let headers = ["X-Tot-Instance": "project-fixture"]
        let response = HTTPURLResponse(url: request.url!, statusCode: authorized ? 200 : 403,
                                       httpVersion: nil, headerFields: headers)!
        var payload: [String: Any] = ["items": Array(Self.items[range])]
        if (value("window") == "recent" || value("beforePosition") != nil) && range.lowerBound > 0 {
            payload["historyBefore"] = range.lowerBound
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: payload))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@main struct WorkerThreadOpeningChecks {
    @MainActor static func main() async throws {
        typealias Fixture = ProjectHistoryResponse
        typealias Entry = WorkerThreadCache.Entry
        typealias Window = WorkerTranscript.ReadWindow
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Fixture.self]
        let api = BackendClient(record: ConnectionRecord(endpoint: Fixture.origin, instanceId: "project-fixture",
            origin: Fixture.origin, deviceId: "fixture", accessToken: "synthetic", expiresAt: nil, scopes: ["read"]),
            configuration: configuration)
        defer { api.close() }
        let worker = WorkerReference(threadId: Fixture.thread, environmentId: Fixture.environment, title: "Synthetic project", status: "")
        func read(_ window: Window) async throws -> WorkerTranscript.Page {
            try await WorkerThreadCache.readPage(worker, window: window, api: api)
        }
        let stale = Entry.opening(try await read(.before(350)), cached: nil)
        let mode = Window(older: false, fresh: false, keepReadingPosition: false, before: stale.before, after: stale.after)
        precondition(mode == .recent)
        let latest = try await read(mode)
        let opened = Entry.opening(latest, cached: stale)
        precondition(opened.items.compactMap(\.position) == Array(1_766..<1_816))
        precondition(opened.before == 1_766 && opened.after == 1_814)
        let rows = WorkerTranscript.rows(opened.items, runs: [], activeRunId: nil, projectBot: true)
        precondition(rows.last?.id == "item-1815" && !rows.contains { $0.id == "item-349" })
        func confirmedReplies(_ rows: [WorkerTranscript.Row]) -> [String] {
            rows.compactMap {
                if case .message(let item) = $0, item.isAssistant, !item.running { return item.id }
                return nil
            }
        }
        var unread = UnreadReplyBoundary()
        unread.observe(confirmedReplies(rows))
        precondition(unread.first == nil)
        precondition(Window(older: false, fresh: false, keepReadingPosition: true,
                            before: stale.before, after: stale.after) == .after(348))
        precondition(Window(older: false, fresh: true, keepReadingPosition: false,
                            before: opened.before, after: opened.after) == .after(1_814))
        let firstEarlier = try await read(.before(opened.before!))
        precondition(firstEarlier.items.last?.position == 1_765)
        let tailAgain = try await read(.after(opened.after!))
        precondition(tailAgain.items.map(\.id) == ["item-1815"])
        let overlapping = Array(firstEarlier.items + opened.items.prefix(10))
        var cached = Entry(items: overlapping, page: firstEarlier, before: firstEarlier.historyBefore, after: 1_774,
                           expanded: ["item-1767"])
        let seam = firstEarlier.items.count + 1
        cached.items[seam].text! += " Reader expanded the remainder."
        var shortened = latest.items
        shortened[1].nextTextOffset = shortened[1].text!.count
        // A transport snapshot can contain only the prefix of a message already expanded locally.
        let partial = try JSONDecoder().decode(WorkerTranscript.Page.self, from: JSONEncoder().encode(
            FixturePage(items: shortened, historyBefore: latest.historyBefore)))
        let joined = Entry.opening(partial, cached: cached)
        precondition(joined.items.compactMap(\.position) == Array(1_716..<1_816))
        precondition(joined.before == 1_716 && joined.expanded == ["item-1767"] && joined.items[seam].text == cached.items[seam].text)
        let empty = try JSONDecoder().decode(WorkerTranscript.Page.self, from: Data(#"{"items":[]}"#.utf8))
        precondition(Entry.opening(empty, cached: stale).items.isEmpty)

        var history = opened.items
        var before = opened.before
        while let cursor = before {
            let page = try await read(.before(cursor))
            history.insert(contentsOf: page.items, at: 0)
            before = page.historyBefore
        }
        precondition(history.compactMap(\.position) == Array(0..<Fixture.count))
        precondition(Set(history.map(\.id)).count == Fixture.count)
        let historyReplies = confirmedReplies(WorkerTranscript.rows(history, runs: [], activeRunId: nil, projectBot: true))
        unread.observe(historyReplies)
        precondition(unread.first == nil)
        unread.observe(historyReplies + ["new-reply"])
        unread.observe(historyReplies + ["new-reply", "later-reply"])
        precondition(unread.first == "new-reply")
        print("Cold open shows item-1815 immediately; explicit paging recovers all 1816 unique items in order.")

        let scratch = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let copy = scratch.appending(path: "worker.json")
        defer { try? WorkerThreadCache.removeSnapshots(at: scratch) }
        let busy = Entry(items: Array(history.suffix(700)), page: latest, before: 1_116, after: 1_814)
        let clock = ContinuousClock()
        let measure = CommandLine.arguments.contains("--benchmark")
        for _ in 0..<(measure ? 5 : 1) {
            let beforeStart = clock.now
            var after = stale.after!
            var count = 0
            while after < opened.after! {
                let page = try await read(.after(after))
                guard let end = page.items.last?.position, end - 1 > after else { preconditionFailure("No forward progress") }
                after = end - 1; count += 1
            }
            let beforeTime = beforeStart.duration(to: clock.now)
            let afterStart = clock.now
            let entry = Entry.opening(try await read(mode), cached: stale)
            let afterTime = afterStart.duration(to: clock.now)
            precondition(count == 30 && entry.items.last?.id == "item-1815")

            let start = clock.now
            let bytes = try JSONEncoder().encode(busy)
            let encodeTime = start.duration(to: clock.now)
            precondition(bytes.count < 1_500_000)
            let queueStart = clock.now
            WorkerThreadCache.writeSnapshot(busy, to: copy)
            let queueTime = queueStart.duration(to: clock.now)
            for _ in 0..<100 where !FileManager.default.fileExists(atPath: copy.path) {
                try await Task.sleep(for: .milliseconds(10))
            }
            let saved = try JSONDecoder().decode(Entry.self, from: Data(contentsOf: copy))
            precondition(saved.items == busy.items && saved.after == busy.after)
            try WorkerThreadCache.removeSnapshots(at: scratch)
            if measure {
                print("Fixture: \(count) sequential pages \(beforeTime) → one recent page \(afterTime); \(bytes.count) bytes, UI actor encode \(encodeTime) → enqueue \(queueTime).")
            }
        }
    }

    private struct FixturePage: Encodable {
        let items: [WorkerTranscript.Item]
        let historyBefore: Int?
    }
}
