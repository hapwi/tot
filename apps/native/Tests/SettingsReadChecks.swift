import Foundation

private final class SlowSettingsResponse: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let request = self.request
        Task {
            do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                headerFields: ["X-Tot-Instance": "test-host"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data("\"\(UUID())\"".utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }
    override func stopLoading() {}
}

extension ProtocolChecks {
    @MainActor static func settingsAndEcho() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SlowSettingsResponse.self]
        let record = ConnectionRecord(endpoint: "https://fixture.invalid", instanceId: "test-host",
            origin: "https://fixture.invalid", deviceId: "fixture", accessToken: "", expiresAt: nil, scopes: ["read"])
        let api = BackendClient(record: record, configuration: config)
        defer { api.close() }
        let path = "/api/projects"
        async let first: String = api.setting(path)
        async let second: String = api.setting(path)
        let (a, b) = try await (first, second)
        check(a == b, "Concurrent requests must share a single response")
        async let refresh: String = api.setting(path)
        let visible: String? = await api.cachedSetting(path)
        check(visible == a, "A slow refresh must keep the previous content ready")
        let updated = try await refresh
        check(updated != a)
        let cached: String? = await api.cachedSetting(path)
        check(cached == updated)
        let other = BackendClient(record: record, configuration: config)
        let isolated: String? = await other.cachedSetting(path)
        check(isolated == nil, "Pairings must not share settings")
        other.close()

        let host = UUID().uuidString
        func pairing(_ device: String) -> ConnectionRecord {
            ConnectionRecord(endpoint: record.endpoint, instanceId: host, origin: record.origin,
                             deviceId: device, accessToken: "", expiresAt: nil, scopes: ["read"])
        }
        let paired = pairing(UUID().uuidString)
        let folders = ProjectFolders(record: paired)
        defer { folders.clear() }
        folders.accept(Data(#"{"ready":true,"projects":[{"id":"one","title":"Nicolette"}]}"#.utf8))
        check(ProjectFolders(record: paired).rows?.first?.title == "Nicolette", "Folders must be available before a host read")
        check(ProjectFolders(record: pairing(UUID().uuidString)).rows == nil, "Other pairings must not see these folders")
        folders.accept(Data(#"{"ready":true,"projects":[]}"#.utf8))
        check(ProjectFolders(record: paired).rows == [], "Removed folders must disappear on refresh")
        folders.clear()
        check(ProjectFolders(record: paired).rows == nil, "Forgetting a pairing must clear saved folders")

        let original = ChatMessage(id: "start", role: "user", text: "First", work_id: "start",
                                   run_id: nil, created_at: "2026-11-19T00:00:00.000Z", localEcho: true)
        let followUp = ChatMessage(id: "steer", role: "user", text: "Second", work_id: "steer",
                                  run_id: nil, created_at: "2026-11-19T00:00:01.000Z", localEcho: true)
        let echo = [original.id: original, followUp.id: followUp]
        var accepted = original
        accepted.localEcho = nil
        for hostMessages in [[], [accepted]] {
            let input = ConversationInput(optimistic: echo, older: [], recent: [], replies: [],
                                          thread: hostMessages, activity: [:])
            let result = await Task.detached { input.project() }.value
            check(result.messages.map(\.id) == ["start", "steer"])
            check(result.rows.map(\.id).suffix(2) == ["message:start", "message:steer"])
            check((result.messages[0].localEcho == true) == hostMessages.isEmpty)
        }
        try directSteeringReceipts()
        print("Settings cache, connection isolation and stable first-message and follow-up bubbles passed")
    }
}


private final class HostUpdateFixture: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "phone-update-fixture.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let body: Data
        let status: Int
        let fixtureHost = request.value(forHTTPHeaderField: "Origin") == "https://phone-update-fixture.invalid"
            && request.value(forHTTPHeaderField: "X-Tot-Instance") == "update-fixture"
            && request.value(forHTTPHeaderField: "Authorization") == "Bearer mock-only"
        if fixtureHost, request.url?.path == "/api/host-app-update", request.httpMethod == "GET" {
            status = 200
            body = Data(#"{"instanceId":"update-fixture","backendVersion":"0.79.0","appVersion":"0.79.0","available":true,"request":null}"#.utf8)
        } else if fixtureHost, request.url?.path == "/api/desktop-updates", request.httpMethod == "GET",
                  request.url?.query() == "current=0.79.0&refresh=1" {
            status = 200
            body = Data(#"{"available":true,"version":"0.80.0"}"#.utf8)
        } else if fixtureHost, request.url?.path == "/api/host-app-update", request.httpMethod == "POST",
                  request.value(forHTTPHeaderField: "X-Tot-Request") == "1",
                  let requestBody = (request.httpBody ?? readStreamBody()),
                  let update = try? JSONDecoder().decode([String: String].self, from: requestBody),
                  update == ["version": "0.80.0", "instanceId": "update-fixture"] {
            status = 200
            body = Data(#"{"instanceId":"update-fixture","backendVersion":"0.79.0","appVersion":"0.79.0","available":true,"request":{"id":"mock-only","version":"0.80.0","phase":"queued"}}"#.utf8)
        } else {
            status = 400
            body = Data(#"{"error":"Unexpected fixture request"}"#.utf8)
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
            headerFields: ["X-Tot-Instance": "update-fixture", "Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    private func readStreamBody() -> Data? {
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var buffer = [UInt8](repeating: 0, count: 256)
        var result = Data()
        while result.count < 4096 {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count < 0 { return nil }
            if count == 0 { return result }
            result.append(contentsOf: buffer.prefix(count))
        }
        return nil
    }

    override func stopLoading() {}
}

extension ProtocolChecks {
    @MainActor static func phoneHostUpdates() async throws {
        struct Update: Decodable, Sendable {
            let instanceId, backendVersion: String
            let available: Bool
            let request: BackendClient.HostUpdateNotice.Request?
        }
        struct Release: Decodable, Sendable { let available: Bool; let version: String }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [HostUpdateFixture.self]
        let base = "https://phone-update-fixture.invalid"
        let record = ConnectionRecord(endpoint: base, instanceId: "update-fixture",
            origin: base, deviceId: "mock-device", accessToken: "mock-only", expiresAt: nil,
            scopes: ["read", "chat:write", "settings:write", "agents:operate", "approvals:answer", "t3:connect", "work:manage"])
        check(record.fullControl)
        let api = BackendClient(record: record, configuration: config)
        defer { api.close() }
        let installed: Update = try await api.setting("/api/host-app-update")
        check(installed.available && installed.request == nil)
        let release: Release = try await api.get("/api/desktop-updates?current=\(installed.backendVersion)&refresh=1")
        check(release.available && release.version == "0.80.0")
        let accepted: Update = try await api.postResult("/api/host-app-update", [
            "version": release.version, "instanceId": installed.instanceId,
        ])
        check(accepted.request?.version == release.version && accepted.request?.phase == .queued)
        print("Isolated phone update connection, release check and mocked versioned request passed")
    }
}
