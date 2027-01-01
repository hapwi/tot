import Foundation

/// A foreground connection to the same Orchestrator V2 command stream used by Tot desktop.
///
/// One authenticated socket carries both `orchestration.dispatchCommand` writes and a bounded
/// `orchestration.subscribeThread` stream for the conversation thread. Ordered batches reach
/// `onThreadBatch`; the owner keeps the projection. A receipt finishes on the server's
/// `Exit`, or when the thread shows a user message with the exact same id. A command is never
/// resent: an unconfirmed write either reconciles against the thread or fails after a deadline.
@MainActor
final class ConversationSocket {
    typealias Receipt = AsyncThrowingStream<Void, Error>

    private struct Write {
        let continuation: Receipt.Continuation
        /// Nil once the channel that carried the command is gone, or its `Exit` was inconclusive.
        var requestId: String?
        var deadline: Task<Void, Never>?
    }
    private typealias ItemReceipt = AsyncThrowingStream<Data, Error>

    private static let receiptDeadline: Duration = .seconds(45)
    private static let reconciliationGrace: Duration = .seconds(10)

    let target: ConversationTarget
    private let api: BackendClient
    private let session: URLSession
    private let onThreadBatch: @MainActor (Data) -> Void
    private let onWriteAvailability: @MainActor (Bool) -> Void
    private let onAvailability: @MainActor (Bool) -> Void
    private var opening: Task<URLSessionWebSocketTask, Error>?
    private var socket: URLSessionWebSocketTask?
    private var routeProbe: Task<Void, Never>?
    private var heartbeat: Task<Void, Never>?
    private var lastFrame = ContinuousClock.now
    private var closed = false
    private var paused = false
    private var requestNumber = 0
    /// Keyed by message id, so a message id can only be in flight once.
    private var writes: [String: Write] = [:]
    /// Live dispatch request id to message id, for the current channel only.
    private var requests: [String: String] = [:]
    private var itemReads: [String: ItemReceipt.Continuation] = [:]
    private var subscription: String?
    private var synchronized = false
    /// Advance only with batches handed to the retained projection.
    private(set) var sequence: Int?
    private var threadBatch: [[String: Any]] = []
    private var replyText = ReplyTextStream()
    /// Falls back to whole replies if an append ever fails to line up with the text held here.
    private var acceptsTextAppends = true
    private var subscribeFailures = 0
    private var resubscribe: Task<Void, Never>?
    private var reconnectAttempts = 0
    private var reconnect: Task<Void, Never>?

    init(api: BackendClient, target: ConversationTarget, configuration: URLSessionConfiguration = .ephemeral,
         onThreadBatch: @escaping @MainActor (Data) -> Void = { _ in },
         onWriteAvailability: @escaping @MainActor (Bool) -> Void = { _ in },
         onAvailability: @escaping @MainActor (Bool) -> Void = { _ in }) {
        self.api = api
        self.target = target
        self.onThreadBatch = onThreadBatch
        self.onWriteAvailability = onWriteAvailability
        self.onAvailability = onAvailability
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 12
        session = URLSession(configuration: configuration, delegate: NoRedirectDelegate(), delegateQueue: nil)
    }

    /// Release the connection while iOS is backgrounded, but keep its cursor and projection.
    func pause() {
        guard !closed else { return }
        paused = true
        opening?.cancel()
        reconnect?.cancel(); reconnect = nil
        resubscribe?.cancel(); resubscribe = nil
        if let socket { disconnect(socket) }
        session.flush {}
    }

    func close() {
        guard !closed else { return }
        closed = true
        opening?.cancel()
        reconnect?.cancel(); reconnect = nil
        resubscribe?.cancel(); resubscribe = nil
        if let socket { disconnect(socket) }
        session.invalidateAndCancel()
        for id in Array(writes.keys) { settle(id, TotError.message("Connection interrupted.")) }
    }

    /// Opens the socket and its thread subscription. Call again on return to the foreground.
    func warm() async {
        guard !closed, !paused else { return }
        reconnectAttempts = 0
        subscribeFailures = 0
        do {
            let channel = try await connect()
            subscribe(channel)
        } catch { scheduleReconnect() }
    }

    /// Wake a pending retry without disturbing a healthy socket or an in-flight message receipt.
    func retryIfNeeded() async {
        guard !closed else { return }
        paused = false
        guard !synchronized else { return }
        reconnect?.cancel(); reconnect = nil
        resubscribe?.cancel(); resubscribe = nil
        await warm()
    }

    /// A real interface handoff can leave a synchronized socket pointing at the previous route.
    func probeRoute() {
        guard synchronized, let channel = socket, routeProbe == nil else { return }
        let sent = ContinuousClock.now
        send(["_tag": "Ping"], on: channel)
        routeProbe = Task {
            do { try await Task.sleep(for: .seconds(3)) } catch { return }
            routeProbe = nil
            if socket === channel, lastFrame < sent { disconnect(channel) }
        }
    }

    private func connect() async throws -> URLSessionWebSocketTask {
        guard !closed, !paused else { throw CancellationError() }
        if let socket { return socket }
        if let opening { return try await opening.value }
        let attempt = Task {
            let grant = try api.request("/api/chat/browser-session", method: "POST", data: Data("{}".utf8))
            let (data, response) = try await session.data(for: grant)
            try Task.checkCancellation()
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
            try Task.checkCancellation()
            guard let url = address.url, !closed, !paused else { throw CancellationError() }
            let channel = session.webSocketTask(with: url)
            socket = channel
            channel.resume()
            // Both the paired host's thread grant and its socket ticket have been verified.
            // URLSession can accept a write while the subscription history is downloading.
            onWriteAvailability(true)
            Task { await self.listen(channel) }
            self.watch(channel)
            self.subscribe(channel)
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
        var command: [String: Any] = [
            "type": "message.dispatch", "commandId": "tot-ios:" + message.id, "threadId": target.threadId,
            "messageId": message.id, "text": message.text, "attachments": [], "createdBy": "user",
            "creationSource": "mobile", "deliveryIntent": "auto", "preserveActiveModel": true,
            "dispatchMode": message.steerRunId.map { ["type": "steer_active", "targetRunId": $0] } ?? ["type": "start_immediately"]
        ]
        if let context = message.payload["context"] { command["context"] = context }
        _ = try await connect()
        link(message.id)
        return try await dispatch(command, key: message.id)
    }

    /// The command frame carries no device identity, so the host learns this browserless sender
    /// through its authenticated HTTP link instead. It runs beside the write, never ahead of it,
    /// and never resends the message; the host keeps the first owner of an input.
    private func link(_ messageId: String) {
        guard let body = try? JSONSerialization.data(withJSONObject: [
            "id": messageId, "environmentId": target.environmentId, "threadId": target.threadId, "clientBrowser": "none"
        ]) else { return }
        Task { [api, session] in
            for attempt in 0..<3 {
                if attempt > 0 { try? await Task.sleep(for: .milliseconds(500 << attempt)) }
                do {
                    let (data, response) = try await session.data(for: api.request("/api/chat/input-client", method: "POST", data: body))
                    try api.validate(response, data: data)
                    return
                } catch TotError.http(let status, _) where status < 500 {
                    return
                } catch {}
            }
        }
    }

    func steerQueued(run: String, into targetRun: String) async throws {
        let key = "tot-ios:steer:" + run + ":" + targetRun
        let receipt = try await dispatch([
            "type": "queued-message.promote-to-steer", "commandId": key, "threadId": target.threadId,
            "queuedRunId": run, "targetRunId": targetRun
        ], key: key)
        for try await _ in receipt {}
    }

    /// Reads the detail for a user-facing card on the existing authenticated conversation socket.
    func readTurnItem(_ lookup: ConversationVisual.Lookup) async throws -> Data {
        try await read("orchestration.getTurnItem", payload: ["threadId": lookup.threadId, "itemId": lookup.itemId])
    }

    func visualURL(_ reference: HTMLVisualReference) async throws -> URL {
        try await assetURL([
            "_tag": "attachment", "attachmentId": reference.attachmentId, "fileName": "visual.html",
            "mimeType": "text/html", "disposition": "inline"
        ])
    }

    func linkedImage(_ path: String) async throws -> Data {
        let url = try await assetURL(["_tag": "media-file", "threadId": target.threadId, "path": path])
        return try await readImage(url)
    }

    func threadImage(_ photo: Photo) async throws -> Data {
        let url = try await assetURL([
            "_tag": "attachment", "attachmentId": photo.id, "fileName": photo.name,
            "mimeType": photo.mimeType, "disposition": "inline"
        ])
        return try await readImage(url)
    }

    private func readImage(_ url: URL) async throws -> Data {
        // The gateway also requires the browser cookie issued during this socket's bootstrap.
        // A signed URL on its own is not enough, and the API client's session disables cookies.
        let (data, response) = try await session.data(for: URLRequest(url: url))
        guard let http = response as? HTTPURLResponse else { throw TotError.message("The host returned an invalid image response.") }
        guard (200..<300).contains(http.statusCode) else {
            throw TotError.message("The host could not load this image (HTTP \(http.statusCode)).")
        }
        guard http.mimeType?.hasPrefix("image/") == true, data.count <= 50 * 1024 * 1024 else {
            throw TotError.message("The host response is not a supported image.")
        }
        return data
    }

    private func assetURL(_ resource: [String: Any]) async throws -> URL {
        struct Asset: Decodable { let relativeUrl: String }
        let data = try await read("assets.createUrl", payload: ["resource": resource])
        let path = try JSONDecoder().decode(Asset.self, from: data).relativeUrl
        let origin = try ConnectionRecord.secureOrigin(api.record.endpoint)
        guard path.hasPrefix("/api/assets/"),
              let url = URL(string: path, relativeTo: origin)?.absoluteURL,
              url.scheme == origin.scheme, url.host == origin.host, url.port == origin.port,
              url.user == nil, url.password == nil, url.fragment == nil,
              url.standardized.path.hasPrefix("/api/assets/") else {
            throw TotError.message("The attachment address is invalid.")
        }
        return url
    }

    private func read(_ method: String, payload: [String: Any]) async throws -> Data {
        let channel = try await connect()
        try Task.checkCancellation()
        let id = nextRequestId()
        let bytes = try JSONSerialization.data(withJSONObject: [
            "_tag": "Request", "id": id, "tag": method, "headers": [], "payload": payload
        ])
        let (receipt, continuation) = ItemReceipt.makeStream()
        itemReads[id] = continuation
        let deadline = Task {
            try? await Task.sleep(for: .seconds(12))
            guard !Task.isCancelled else { return }
            itemReads.removeValue(forKey: id)?.finish(throwing: TotError.message("The host took too long to load this card."))
        }
        defer {
            deadline.cancel()
            itemReads.removeValue(forKey: id)
        }
        try await channel.send(.string(String(decoding: bytes, as: UTF8.self)))
        for try await result in receipt { return result }
        throw CancellationError()
    }

    func readHistory(before cursor: String) async throws -> Data {
        _ = try await connect()
        let origin = try ConnectionRecord.secureOrigin(api.record.endpoint)
        var url = URLComponents(url: origin, resolvingAgainstBaseURL: false)
        guard let thread = target.threadId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else {
            throw TotError.message("The conversation address is invalid.")
        }
        url?.percentEncodedPath = "/api/orchestration/threads/\(thread)/history"
        url?.queryItems = [.init(name: "cursor", value: cursor)]
        guard let address = url?.url else { throw TotError.message("The conversation address is invalid.") }
        var request = URLRequest(url: address)
        request.setValue("2", forHTTPHeaderField: "X-T3-Orchestration-Protocol")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        // The desktop history route uses the same scoped cookie as this socket.
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw TotError.message("Earlier chat cards could not load. Try again.")
        }
        return data
    }

    private func dispatch(_ command: [String: Any], key: String) async throws -> Receipt {
        let channel = try await connect()
        guard writes[key] == nil else { throw TotError.message("This command is already sending.") }
        let id = nextRequestId()
        let bytes = try JSONSerialization.data(withJSONObject: ["_tag": "Request", "id": id, "tag": "orchestration.dispatchCommand", "payload": command, "headers": []])
        let (receipt, continuation) = Receipt.makeStream()
        writes[key] = Write(continuation: continuation, requestId: id, deadline: expire(key, after: Self.receiptDeadline))
        requests[id] = key
        do { try await channel.send(.string(String(decoding: bytes, as: UTF8.self))) }
        catch {
            // The frame may have left before the failure. Reconcile against the thread, never resend.
            orphan(key)
            disconnect(channel)
        }
        return receipt
    }

    // MARK: Thread subscription

    private func subscribe(_ channel: URLSessionWebSocketTask) {
        guard !closed, !paused, socket === channel, subscription == nil else { return }
        resubscribe?.cancel(); resubscribe = nil
        let id = nextRequestId()
        subscription = id
        synchronized = false
        onAvailability(false)
        var input: [String: Any] = ["threadId": target.threadId, "acceptBoundedSnapshot": true, "acceptCompactTurnItems": true, "requestCompletionMarker": true]
        if acceptsTextAppends { input["acceptTextAppends"] = true }
        if let sequence { input["afterSequence"] = sequence }
        send(["_tag": "Request", "id": id, "tag": "orchestration.subscribeThread", "payload": input, "headers": []], on: channel)
    }

    private func subscriptionEnded(on channel: URLSessionWebSocketTask) {
        endThreadDelivery()
        subscription = nil
        subscribeFailures += 1
        let delay = Self.backoff(subscribeFailures, base: 0.25, cap: 8)
        resubscribe = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            self.resubscribe = nil
            self.subscribe(channel)
        }
    }

    /// Returns false, publishing nothing, when the chunk extends text this client does not hold.
    /// The caller drops the channel, and the next subscription resumes from the published cursor.
    @discardableResult
    func receiveThreadChunk(_ values: [Any]) -> Bool {
        guard let values = replyText.restore(values) else {
            acceptsTextAppends = false
            return false
        }
        for value in values { receive(value) }
        if synchronized { flushThreadBatch() }
        return true
    }

    // A large newest message travels over authenticated HTTP. Restore it before
    // publishing the snapshot so neither the cursor nor a receipt advances early.
    static func restoringNewestPage(_ data: Data, in snapshot: [String: Any], thread: String) throws -> [String: Any] {
        guard var projection = snapshot["projection"] as? [String: Any],
              (projection["thread"] as? [String: Any])?["id"] as? String == thread,
              let page = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = page["items"] as? [[String: Any]], !rows.isEmpty,
              rows.allSatisfy({ $0["sourceThreadId"] as? String == thread }),
              let more = page["hasMoreHistory"] as? Bool,
              !more || (page["nextCursor"] as? String)?.isEmpty == false else {
            throw TotError.message("The latest chat message could not load.")
        }
        projection["visibleTurnItems"] = rows
        var restored = snapshot
        restored["projection"] = projection
        restored["historyCursor"] = more ? page["nextCursor"] : nil
        restored["hasMoreHistory"] = more
        restored.removeValue(forKey: "loadNewestPage")
        return restored
    }

    func endThreadDelivery() {
        // A retry starts at the last published cursor, never halfway through catch-up.
        threadBatch.removeAll(keepingCapacity: true)
        replyText = ReplyTextStream()
        synchronized = false
        onAvailability(false)
    }

    private func receive(_ value: Any) {
        guard let item = value as? [String: Any], let kind = item["kind"] as? String else { return }
        var confirmed: Set<String> = []
        switch kind {
        case "event":
            guard let next = Self.int(item["sequence"]) else { return }
            // Resumed replay overlaps the live tail; the server leaves dedupe to the client.
            if let received = Self.int(threadBatch.last?["sequence"]) ?? sequence, next <= received { return }
            threadBatch.append(item)
            if let event = item["event"] as? [String: Any] { confirmed = Self.userMessageIds(event: event) }
        case "snapshot":
            threadBatch = [item]
            flushThreadBatch()
            if let projection = item["projection"] as? [String: Any] { confirmed = Self.userMessageIds(projection: projection) }
        case "synchronized":
            flushThreadBatch()
            synchronized = true
            onAvailability(true)
        default: return
        }
        subscribeFailures = 0
        reconnectAttempts = 0
        for id in confirmed { settle(id, nil) }
        if kind == "synchronized" {
            // The thread is current. Writes whose receipt was lost and are still missing get a short grace.
            for (id, write) in writes where write.requestId == nil { reschedule(id, after: Self.reconciliationGrace) }
        }
    }

    private func flushThreadBatch() {
        guard let last = threadBatch.last else { return }
        if let data = try? JSONSerialization.data(withJSONObject: threadBatch) {
            sequence = Self.int(last["sequence"] ?? last["snapshotSequence"]) ?? sequence
            onThreadBatch(data)
        }
        threadBatch.removeAll(keepingCapacity: true)
    }

    private static func userMessageIds(event: [String: Any]) -> Set<String> {
        guard let type = event["type"] as? String, let payload = event["payload"] as? [String: Any] else { return [] }
        switch type {
        case "message.updated": return payload["role"] as? String == "user" ? Set([payload["id"] as? String].compactMap { $0 }) : []
        case "turn-item.updated": return userMessageIds(turnItem: payload)
        case "run.created", "run.updated": return Set([payload["userMessageId"] as? String].compactMap { $0 })
        default: return []
        }
    }

    private static func userMessageIds(projection: [String: Any]) -> Set<String> {
        var ids: Set<String> = []
        for message in projection["messages"] as? [[String: Any]] ?? [] where message["role"] as? String == "user" {
            if let id = message["id"] as? String { ids.insert(id) }
        }
        for run in projection["runs"] as? [[String: Any]] ?? [] {
            if let id = run["userMessageId"] as? String { ids.insert(id) }
        }
        for item in projection["turnItems"] as? [[String: Any]] ?? [] { ids.formUnion(userMessageIds(turnItem: item)) }
        for row in projection["visibleTurnItems"] as? [[String: Any]] ?? [] {
            if let item = row["item"] as? [String: Any] { ids.formUnion(userMessageIds(turnItem: item)) }
        }
        return ids
    }

    private static func userMessageIds(turnItem: [String: Any]) -> Set<String> {
        guard turnItem["type"] as? String == "user_message", let id = turnItem["messageId"] as? String else { return [] }
        return [id]
    }

    // MARK: Receipts

    private func settle(_ messageId: String, _ error: Error?) {
        guard let write = writes.removeValue(forKey: messageId) else { return }
        if let request = write.requestId { requests[request] = nil }
        write.deadline?.cancel()
        if let error { write.continuation.finish(throwing: error) } else { write.continuation.finish() }
    }

    /// The command's own response can no longer arrive; only the thread can confirm it now.
    private func orphan(_ messageId: String) {
        if let request = writes[messageId]?.requestId { requests[request] = nil }
        writes[messageId]?.requestId = nil
        if synchronized { reschedule(messageId, after: Self.reconciliationGrace) }
    }

    private func reschedule(_ messageId: String, after delay: Duration) {
        writes[messageId]?.deadline?.cancel()
        writes[messageId]?.deadline = expire(messageId, after: delay)
    }

    private func expire(_ messageId: String, after delay: Duration) -> Task<Void, Never> {
        Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.settle(messageId, TotError.message("The host did not confirm this message."))
        }
    }

    private func finishDispatch(_ messageId: String, exit: [String: Any]?) {
        if exit?["_tag"] as? String == "Success", (exit?["value"] as? [String: Any])?["sequence"] is NSNumber {
            return settle(messageId, nil)
        }
        let causes = exit?["cause"] as? [[String: Any]] ?? []
        if let failure = causes.first(where: { $0["_tag"] as? String == "Fail" })?["error"] as? [String: Any] {
            // A typed rejection from intake is definitive.
            let detail = (failure["detail"] as? String) ?? (failure["message"] as? String)
            return settle(messageId, TotError.message(detail ?? "The host could not accept this message."))
        }
        // An interrupted or defective handler may have stored the command. Let the thread decide.
        orphan(messageId)
    }

    // MARK: Channel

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
                guard self.socket === channel, let frame = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
                lastFrame = .now
                let requestId = Self.requestId(frame["requestId"])
                switch frame["_tag"] as? String {
                case "Ping":
                    send(["_tag": "Pong"], on: channel)
                case "Chunk":
                    guard let requestId else { continue }
                    if requestId == subscription {
                        var values = frame["values"] as? [Any] ?? []
                        for index in values.indices {
                            guard let snapshot = values[index] as? [String: Any],
                                  snapshot["kind"] as? String == "snapshot",
                                  snapshot["loadNewestPage"] as? Bool == true else { continue }
                            guard let cursor = snapshot["historyCursor"] as? String, !cursor.isEmpty else { return }
                            let page = try await readHistory(before: cursor)
                            guard self.socket === channel, subscription == requestId else { return }
                            values[index] = try Self.restoringNewestPage(page, in: snapshot, thread: target.threadId)
                        }
                        guard receiveThreadChunk(values) else { return }
                    }
                    // The server holds the next chunk until this one is acknowledged.
                    if self.socket === channel { send(["_tag": "Ack", "requestId": requestId], on: channel) }
                case "Exit":
                    guard let requestId else { continue }
                    if requestId == subscription {
                        subscriptionEnded(on: channel)
                    } else if let messageId = requests.removeValue(forKey: requestId) {
                        finishDispatch(messageId, exit: frame["exit"] as? [String: Any])
                    } else if let itemRead = itemReads.removeValue(forKey: requestId) {
                        let exit = frame["exit"] as? [String: Any]
                        if exit?["_tag"] as? String == "Success", let value = exit?["value"] as? [String: Any],
                           let bytes = try? JSONSerialization.data(withJSONObject: value) {
                            itemRead.yield(bytes)
                            itemRead.finish()
                        } else {
                            itemRead.finish(throwing: TotError.message("The host could not load this card."))
                        }
                    }
                case "Defect", "ClientProtocolError":
                    return
                default: break
                }
            }
        } catch { return }
    }

    private func send(_ frame: [String: Any], on channel: URLSessionWebSocketTask) {
        guard let bytes = try? JSONSerialization.data(withJSONObject: frame) else { return }
        let text = String(decoding: bytes, as: UTF8.self)
        Task {
            do { try await channel.send(.string(text)) } catch { self.disconnect(channel) }
        }
    }

    private func disconnect(_ channel: URLSessionWebSocketTask) {
        guard self.socket === channel else { return }
        endThreadDelivery()
        socket = nil
        routeProbe?.cancel(); routeProbe = nil
        onWriteAvailability(false)
        subscription = nil
        resubscribe?.cancel(); resubscribe = nil
        heartbeat?.cancel(); heartbeat = nil
        channel.cancel(with: .goingAway, reason: nil)
        // A lost receipt is not a failure: the resumed subscription reconciles it, or its deadline does.
        for messageId in requests.values { writes[messageId]?.requestId = nil }
        requests.removeAll()
        for read in itemReads.values { read.finish(throwing: TotError.message("Connection interrupted.")) }
        itemReads.removeAll()
        scheduleReconnect()
    }

    private func scheduleReconnect() {
        guard !closed, !paused, reconnect == nil else { return }
        reconnectAttempts += 1
        let delay = Self.backoff(reconnectAttempts, base: 0.5, cap: 15)
        reconnect = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            self.reconnect = nil
            do { _ = try await self.connect() } catch { self.scheduleReconnect() }
        }
    }

    private func nextRequestId() -> String {
        requestNumber += 1
        return String(requestNumber)
    }

    private static func backoff(_ attempt: Int, base: Double, cap: Double) -> Duration {
        .seconds(min(cap, base * Double(1 << min(attempt - 1, 10))))
    }

    private static func int(_ value: Any?) -> Int? { (value as? NSNumber)?.intValue }

    private static func requestId(_ value: Any?) -> String? {
        if let text = value as? String { return text }
        return (value as? NSNumber)?.stringValue
    }
}
