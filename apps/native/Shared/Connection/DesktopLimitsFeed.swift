import Foundation
import JavaScriptCore

/// Tot 0.30 exposes account windows through the same authenticated stream used by desktop.
@MainActor
final class DesktopLimitsFeed {
    private let session: URLSession
    private var authorized = false

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.timeoutIntervalForRequest = 15
        session = URLSession(configuration: config, delegate: NoRedirectDelegate(), delegateQueue: nil)
    }

    func close() { session.invalidateAndCancel() }

    func read(using api: BackendClient) async throws -> Data {
        let base = try ConnectionRecord.secureOrigin(api.record.endpoint)
        func authorize() async throws {
            let request = try api.request("/api/chat/browser-session", method: "POST", data: Data("{}".utf8))
            let (bytes, response) = try await session.data(for: request)
            try api.validate(response, data: bytes)
            authorized = true
        }
        func ticket() async throws -> (Data, URLResponse) {
            var request = URLRequest(url: base.appending(path: "api/auth/websocket-ticket"))
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue("1", forHTTPHeaderField: "X-Tot-Request")
            request.httpBody = Data("{}".utf8)
            return try await session.data(for: request)
        }
        let renewing = authorized
        if !authorized { try await authorize() }
        var (data, response) = try await ticket()
        if renewing && (response as? HTTPURLResponse)?.statusCode == 401 {
            try await authorize()
            (data, response) = try await ticket()
        }
        struct Ticket: Decodable { let ticket: String }
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let token = try? JSONDecoder().decode(Ticket.self, from: data).ticket, !token.isEmpty,
              var address = URLComponents(url: base, resolvingAgainstBaseURL: false) else {
            throw TotError.message("Couldn’t connect to the host’s limits feed.")
        }
        address.scheme = "wss"
        address.path = "/ws"
        address.queryItems = [.init(name: "wsTicket", value: token), .init(name: "orchestrationProtocol", value: "2")]
        guard let url = address.url else { throw TotError.message("Invalid limits feed address.") }
        let socket = session.webSocketTask(with: url)
        socket.maximumMessageSize = 16 * 1024 * 1024
        socket.resume()
        defer { socket.cancel(with: .normalClosure, reason: nil) }
        return try await withTaskCancellationHandler {
            let deadline = Task {
                try await Task.sleep(for: .seconds(15))
                socket.cancel(with: .goingAway, reason: nil)
            }
            defer { deadline.cancel() }
            try await socket.send(.string(#"{"_tag":"Request","id":"1","tag":"subscribeServerConfig","payload":{"usageLimitSources":true},"headers":[]}"#))
            var providers: [Any]?
            var sources: [Any]?
            while providers == nil || sources == nil {
                guard case .string(let line) = try await socket.receive(),
                      let frame = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else {
                    throw TotError.message("Couldn’t read the host’s limits feed.")
                }
                if frame["_tag"] as? String == "Ping" {
                    try await socket.send(.string(#"{"_tag":"Pong"}"#))
                    continue
                }
                guard frame["requestId"] as? String == "1" else { continue }
                guard frame["_tag"] as? String == "Chunk", let events = frame["values"] as? [[String: Any]] else {
                    throw TotError.message("The host couldn’t provide account limits.")
                }
                for event in events {
                    switch event["type"] as? String {
                    case "snapshot": providers = (event["config"] as? [String: Any])?["providers"] as? [Any]
                    case "providerStatuses": providers = (event["payload"] as? [String: Any])?["providers"] as? [Any]
                    case "usageLimitSourcesUpdated": sources = (event["payload"] as? [String: Any])?["sources"] as? [Any]
                    default: break
                    }
                }
                if providers == nil || sources == nil { try await socket.send(.string(#"{"_tag":"Ack","requestId":"1"}"#)) }
            }
            guard let url = Bundle.main.url(forResource: "limits", withExtension: "js", subdirectory: "HostPanels"),
                  let context = JSContext() else { throw TotError.message("Couldn’t open the limits chart.") }
            context.evaluateScript(try String(contentsOf: url, encoding: .utf8))
            guard let projected = context.objectForKeyedSubscript("TotLimits")?.invokeMethod("project", withArguments: [providers ?? [], sources ?? []]),
                  projected.isString, let json = projected.toString() else { throw TotError.message("Couldn’t read account limits.") }
            return Data(json.utf8)
        } onCancel: { socket.cancel(with: .goingAway, reason: nil) }
    }
}
