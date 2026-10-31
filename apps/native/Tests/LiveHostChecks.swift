import Foundation

extension ProtocolChecks {
    @MainActor
    static func liveHost() async throws {
        let record = try JSONDecoder().decode(ConnectionRecord.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let client = BackendClient(record: record)
        defer { client.close() }
        let state: BackendState = try await client.get("/api/state?messages=150")
        check(state.instanceId == record.instanceId)
        check(!state.messages.isEmpty, "Existing host history must decode")
        check(!state.tasks.isEmpty, "Existing host task projection must decode")
        check(state.coordinator?.backend == "tot-t3", "Use Tot's backend")
        if let cursor = state.history?.cursor {
            struct Page: Decodable, Sendable { let messages: [ChatMessage]; let cursor: String? }
            var components = URLComponents()
            components.path = "/api/messages"
            components.queryItems = [URLQueryItem(name: "limit", value: "10"), URLQueryItem(name: "before", value: cursor)]
            let page: Page = try await client.get(components.string!)
            check(!page.messages.isEmpty, "Earlier history must load through the scoped device grant")
            print("Live host: authenticated state, existing conversation, task projection and older history passed")
        }
        enum Complete: Error { case snapshot }
        var invalidation = false
        do {
            try await client.events { event, data in
                if event == "thread" {
                    let frame = try JSONDecoder().decode(LiveThread.Frame.self, from: data)
                    var live = LiveThread()
                    check(live.apply(frame), "Actual thread frame must apply")
                    if frame.type == "snapshot" {
                        check(invalidation, "Revision must precede initial snapshot")
                        throw Complete.snapshot
                    }
                } else {
                    let value = try JSONSerialization.jsonObject(with: data) as? [String: Any]
                    invalidation = value?["rev"] != nil
                }
            }
        } catch Complete.snapshot {
            print("Live host: authenticated SSE revision and thread snapshot passed")
        }
    }
}
