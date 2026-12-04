import Foundation

private final class GrantFixture: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host?.hasSuffix(".invalid") == true && request.url?.scheme == "https" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let url = request.url!
        let headers = ["X-Tot-Instance": url.host == "wrong-host.invalid" ? "different-host" : "fixture"]
        let path = url.path
        let body: String
        let status: Int
        if path == "/api/state" {
            // Keep the history request pending throughout the handshake.
            return
        }
        switch path {
        case "/api/chat/browser-session":
            status = url.host == "revoked.invalid" ? 401 : 200
            let thread = url.host == "wrong-thread.invalid" ? "retired" : "chat"
            body = "{\"environmentId\":\"env\",\"threadId\":\"\(thread)\"}"
        case "/api/auth/websocket-ticket":
            status = url.host == "no-ticket.invalid" ? 403 : 200
            body = "{\"ticket\":\"fake-ticket\"}"
        default:
            status = 404; body = "{}"
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@main struct ChatReadinessChecks {
    @MainActor static func main() async throws {
        let target = ConversationTarget(environmentId: "env", threadId: "chat")
        for host in ["verified", "wrong-host", "wrong-thread", "revoked", "no-ticket"] {
            let origin = "https://\(host).invalid"
            let record = ConnectionRecord(endpoint: origin, instanceId: "fixture", origin: origin,
                                          deviceId: "phone", accessToken: "fixture", expiresAt: nil, scopes: ["chat:write"])
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [GrantFixture.self]
            let api = BackendClient(record: record, configuration: config)
            let history = Task { try await api.getData("/api/state?messages=150") }
            var granted = false
            let channel = ConversationSocket(api: api, target: target, configuration: config,
                                            onWriteAvailability: { if $0 { granted = true } })
            channel.pause()
            await channel.warm()
            precondition(!granted, "A backgrounded socket must not connect")
            await channel.retryIfNeeded()
            precondition(granted == (host == "verified"), "Unexpected chat readiness for \(host)")
            channel.close(); history.cancel(); api.close()
        }
        print("Chat readiness with pending history, wrong host, stale thread, revoked grant and rejected ticket passed")
    }
}
