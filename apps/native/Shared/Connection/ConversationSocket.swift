import Foundation

/// A foreground connection to the same Orchestrator V2 command stream used by Tot desktop.
@MainActor
final class ConversationSocket {
    typealias Receipt = AsyncThrowingStream<Void, Error>

    let target: ConversationTarget
    private let api: BackendClient
    private let session: URLSession
    private var opening: Task<URLSessionWebSocketTask, Error>?
    private var socket: URLSessionWebSocketTask?
    private var pending: [String: Receipt.Continuation] = [:]
    private var heartbeat: Task<Void, Never>?
    private var lastFrame = ContinuousClock.now
    private var closed = false
    private var requestNumber = 0

    init(api: BackendClient, target: ConversationTarget) {
        self.api = api
        self.target = target
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.timeoutIntervalForRequest = 12
        session = URLSession(configuration: config, delegate: NoRedirectDelegate(), delegateQueue: nil)
    }

    func close() {
        closed = true
        opening?.cancel()
        if let socket { disconnect(socket) }
        session.invalidateAndCancel()
    }

    func warm() async { _ = try? await connect() }

    private func connect() async throws -> URLSessionWebSocketTask {
        guard !closed else { throw CancellationError() }
        if let socket { return socket }
        if let opening { return try await opening.value }
        let attempt = Task {
            let grant = try api.request("/api/chat/browser-session", method: "POST", data: Data("{}".utf8))
            let (data, response) = try await session.data(for: grant)
            try api.validate(response, data: data)
            guard try JSONDecoder().decode(ConversationTarget.self, from: data) == target else {
                throw TotError.message("The host conversation changed. Reopen chat to reconnect.")
            }
            let origin = try ConnectionRecord.secureOrigin(api.record.endpoint)
            var request = URLRequest(url: origin.appending(path: "api/auth/websocket-ticket"))
            request.httpMethod = "POST"
            request.httpBody = Data("{}".utf8)
            request.setValue("1", forHTTPHeaderField: "X-Tot-Request")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let (bytes, ticketResponse) = try await session.data(for: request)
            struct Ticket: Decodable { let ticket: String }
            guard (ticketResponse as? HTTPURLResponse)?.statusCode == 200,
                  let ticket = try? JSONDecoder().decode(Ticket.self, from: bytes), !ticket.ticket.isEmpty,
                  var address = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
                throw TotError.message("The host could not open its chat connection.")
            }
            address.scheme = "wss"; address.path = "/ws"
            address.queryItems = [.init(name: "wsTicket", value: ticket.ticket), .init(name: "orchestrationProtocol", value: "2")]
            guard let url = address.url, !closed else { throw CancellationError() }
            let channel = session.webSocketTask(with: url)
            socket = channel
            channel.resume()
            Task { await self.listen(channel) }
            self.watch(channel)
            return channel
        }
        opening = attempt
        defer { opening = nil }
        return try await attempt.value
    }

    /// The next message may write as soon as this frame is on the socket, independently of its receipt.
    func write(_ message: ComposerDraft.Submission) async throws -> Receipt {
        guard message.conversation == target, message.photos.isEmpty, message.replyTo == nil, message.personaID == nil else {
            throw TotError.message("This message belongs to a different conversation.")
        }
        let channel = try await connect()
        requestNumber += 1
        let id = String(requestNumber)
        var command: [String: Any] = [
            "type": "message.dispatch", "commandId": "tot-ios:" + message.id, "threadId": target.threadId,
            "messageId": message.id, "text": message.text, "attachments": [], "createdBy": "user",
            "creationSource": "mobile", "deliveryIntent": "auto", "preserveActiveModel": true,
            "dispatchMode": message.steerRunId.map { ["type": "steer_active", "targetRunId": $0] } ?? ["type": "start_immediately"]
        ]
        if let context = message.payload["context"] { command["context"] = context }
        let bytes = try JSONSerialization.data(withJSONObject: ["_tag": "Request", "id": id, "tag": "orchestration.dispatchCommand", "payload": command, "headers": []])
        let (receipt, continuation) = Receipt.makeStream()
        pending[id] = continuation
        let timeout = Task {
            try await Task.sleep(for: .seconds(15))
            // Retire a frozen channel. A disconnect never resends an unconfirmed command.
            if self.pending[id] != nil { self.disconnect(channel) }
        }
        continuation.onTermination = { _ in timeout.cancel() }
        do { try await channel.send(.string(String(decoding: bytes, as: UTF8.self))) }
        catch { disconnect(channel); throw error }
        return receipt
    }

    private func watch(_ channel: URLSessionWebSocketTask) {
        lastFrame = .now
        heartbeat = Task {
            do {
                while self.socket === channel {
                    try await Task.sleep(for: .seconds(10))
                    guard lastFrame.duration(to: .now) >= .seconds(10) else { continue }
                    let sent = ContinuousClock.now
                    try await channel.send(.string(#"{"_tag":"Ping"}"#))
                    try await Task.sleep(for: .seconds(5))
                    if lastFrame < sent { disconnect(channel); return }
                }
            } catch { if !Task.isCancelled { disconnect(channel) } }
        }
    }

    private func listen(_ channel: URLSessionWebSocketTask) async {
        defer { disconnect(channel) }
        do {
            while self.socket === channel {
                let data: Data
                switch try await channel.receive() {
                case .string(let text): data = Data(text.utf8)
                case .data(let bytes): data = bytes
                @unknown default: return
                }
                guard let frame = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
                lastFrame = .now
                if frame["_tag"] as? String == "Ping" {
                    try await channel.send(.string(#"{"_tag":"Pong"}"#))
                } else if frame["_tag"] as? String == "Exit", let id = frame["requestId"] as? String,
                          let reply = pending.removeValue(forKey: id) {
                    let exit = frame["exit"] as? [String: Any]
                    if exit?["_tag"] as? String == "Success", (exit?["value"] as? [String: Any])?["sequence"] is NSNumber {
                        reply.finish()
                    } else { reply.finish(throwing: TotError.message("The host could not confirm this message.")) }
                }
            }
        } catch { return }
    }

    private func disconnect(_ channel: URLSessionWebSocketTask) {
        guard self.socket === channel else { return }
        socket = nil
        heartbeat?.cancel(); heartbeat = nil
        channel.cancel(with: .goingAway, reason: nil)
        let receipts = pending.values
        pending.removeAll()
        for receipt in receipts { receipt.finish(throwing: TotError.message("Connection interrupted.")) }
    }
}
