import Foundation

@MainActor
final class BackendClient {
    enum Event: String {
        case initialRevision = "message"
        case change
        case thread
        case threadChanged = "thread-changed"
        case threadHistory = "thread-history"
        case threadHistoryV1 = "thread-history-v1"
        case userMessage = "user-message"
        case hostUpdate = "host-update"
    }

    struct HostUpdateNotice: Codable, Equatable, Sendable {
        struct Request: Codable, Equatable, Sendable {
            enum Phase: String, Codable, Sendable { case queued, downloading, installing, completed, error }
            let id: String
            let version: String
            let phase: Phase
            var active: Bool { phase != .completed && phase != .error }

            func matches(_ other: Self?) -> Bool { id == other?.id && version == other?.version }
        }
        let instanceId: String
        let request: Request?
    }

    let record: ConnectionRecord
    let projectFolders: ProjectFolders
    let imageCacheID = UUID()
    private var projectIcons: [String: Data] = [:]
    private let settingsData = NSCache<NSString, NSData>()
    private var settingsReads: [String: (id: UUID, task: Task<Data, Error>)] = [:]
    private var latestSettingRead: [String: UUID] = [:]
    private var warmedSettings = false
    private var closed = false
    private let session: URLSession
    private let eventProtocolClasses: [AnyClass]?

    init(record: ConnectionRecord, configuration: URLSessionConfiguration = .ephemeral) {
        settingsData.totalCostLimit = 12 * 1024 * 1024
        self.record = record
        projectFolders = ProjectFolders(record: record)
        let config = configuration
        eventProtocolClasses = config.protocolClasses
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.timeoutIntervalForRequest = 45
        session = URLSession(configuration: config, delegate: NoRedirectDelegate(), delegateQueue: nil)
    }

    func close() {
        closed = true
        projectFolders.clear()
        for read in settingsReads.values { read.task.cancel() }
        settingsReads.removeAll()
        latestSettingRead.removeAll()
        settingsData.removeAllObjects()
        session.invalidateAndCancel()
    }

    func request(_ path: String, method: String = "GET", data: Data? = nil,
                 mime: String = "application/json") throws -> URLRequest {
        guard path.hasPrefix("/api/"), !path.hasPrefix("//"),
              let base = try? ConnectionRecord.secureOrigin(record.endpoint),
              let url = URL(string: path, relativeTo: base)?.absoluteURL,
              url.scheme == base.scheme, url.host == base.host, url.port == base.port,
              url.user == nil, url.password == nil, url.fragment == nil else {
            throw TotError.message("The connection or API address is invalid. Pair again if access has expired.")
        }
        var result = URLRequest(url: url)
        result.httpMethod = method
        result.httpBody = data
        result.setValue(record.origin, forHTTPHeaderField: "Origin")
        result.setValue("Bearer \(record.accessToken)", forHTTPHeaderField: "Authorization")
        result.setValue(record.instanceId, forHTTPHeaderField: "X-Tot-Instance")
        result.setValue("application/json", forHTTPHeaderField: "Accept")
        if method == "POST" {
            result.setValue("1", forHTTPHeaderField: "X-Tot-Request")
            result.setValue(mime, forHTTPHeaderField: "Content-Type")
        }
        return result
    }

    func validate(_ response: URLResponse, data: Data = Data()) throws {
        guard let http = response as? HTTPURLResponse else { throw TotError.message("The backend returned an invalid response.") }
        guard (200..<300).contains(http.statusCode) else {
            let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            throw TotError.http(http.statusCode, body?["error"] as? String ?? "Backend request failed (\(http.statusCode)).")
        }
        guard http.value(forHTTPHeaderField: "X-Tot-Instance") == record.instanceId else {
            throw TotError.message(Self.wrongInstance)
        }
    }

    static let wrongInstance = "The response belongs to a different Tot instance. Pair again."

    func get<T: Decodable & Sendable>(_ path: String) async throws -> T {
        let data = try await getData(path)
        return try await Self.decode(T.self, from: data)
    }

    enum SettledWorkers: String { case none, selected }

    /// Reads the project catalog without finished workers, or with only the selected project's.
    /// Older hosts ignore the header and send every project's.
    func projectCatalog<T: Decodable & Sendable>(_ query: String, settledWorkers: SettledWorkers) async throws -> T {
        var req = try request("/api/act-as?" + query)
        req.setValue(settledWorkers.rawValue, forHTTPHeaderField: "X-Tot-Settled-Workers")
        let (data, response) = try await session.data(for: req)
        try validate(response, data: data)
        return try await Self.decode(T.self, from: data)
    }

    /// Only Settings uses these session-local snapshots. Every explicit refresh still reads the host.
    func cachedSetting<T: Decodable & Sendable>(_ path: String) async -> T? {
        guard let bytes = settingsData.object(forKey: path as NSString) else { return nil }
        return try? await Self.decode(T.self, from: bytes as Data)
    }

    func setting<T: Decodable & Sendable>(_ path: String, cacheAs key: String? = nil) async throws -> T {
        let bytes = try await readSetting(path, cacheAs: key ?? path)
        return try await Self.decode(T.self, from: bytes)
    }

    private func readSetting(_ path: String, cacheAs key: String) async throws -> Data {
        guard !closed else { throw CancellationError() }
        if let read = settingsReads[path] { return try await read.task.value }
        let id = UUID()
        latestSettingRead[key] = id
        let task = Task { try await getData(path) }
        settingsReads[path] = (id, task)
        defer {
            if settingsReads[path]?.id == id { settingsReads[path] = nil }
            if latestSettingRead[key] == id { latestSettingRead[key] = nil }
        }
        do {
            let data = try await task.value
            if latestSettingRead[key] == id {
                if key == "/api/projects" { projectFolders.accept(data) }
                settingsData.setObject(data as NSData, forKey: key as NSString, cost: data.count)
            }
            return data
        } catch {
            if latestSettingRead[key] == id, case TotError.http(let status, _) = error, [401, 403].contains(status) {
                if key == "/api/projects" { projectFolders.clear() }
                settingsData.removeObject(forKey: key as NSString)
            }
            throw error
        }
    }

    func forgetProjectFolders() {
        let path = "/api/projects"
        latestSettingRead[path] = nil
        settingsReads.removeValue(forKey: path)?.task.cancel()
        settingsData.removeObject(forKey: path as NSString)
        projectFolders.clear()
    }

    func warmProjectFolders() async {
        let path = "/api/projects"
        guard settingsData.object(forKey: path as NSString) == nil else { return }
        _ = try? await readSetting(path, cacheAs: path)
    }

    /// Reads personas without the project catalog. Older hosts ignore the query and send both.
    static let personasPath = "/api/act-as?view=personas"

    func warmSettings() {
        guard !warmedSettings else { return }
        warmedSettings = true
        // Keep speculative reads bounded so the conversation socket and foreground reads take priority.
        for paths in [["/api/projects", Self.personasPath, "/api/routines?includeHistory=1", "/api/workflows"],
                      ["/api/providers", "/api/machines", "/api/environments", "/api/host-links", "/api/host-app-update", "/api/host-app-update-policy"] + (record.fullControl ? ["/api/app-connections"] : [])] {
            Task(priority: .utility) { [weak self] in
                for path in paths {
                    guard let self, !self.closed else { return }
                    let bytes = try? await self.readSetting(path, cacheAs: path)
                    if path == "/api/providers", let bytes {
                        struct Listing: Decodable, Sendable {
                            struct Provider: Decodable, Sendable { let instanceId: String; let installed, enabled: Bool }
                            let providers: [Provider]?
                        }
                        if let listing = try? await Self.decode(Listing.self, from: bytes),
                           let first = listing.providers?.first, first.installed && first.enabled {
                            var plugins = URLComponents()
                            plugins.path = "/api/provider-plugins"
                            plugins.queryItems = [URLQueryItem(name: "instanceId", value: first.instanceId)]
                            if let key = plugins.string { _ = try? await self.readSetting(key, cacheAs: key) }
                        }
                    }
                }
            }
        }
    }

    func getData(_ path: String) async throws -> Data {
        let (data, response) = try await session.data(for: request(path))
        try validate(response, data: data)
        return data
    }

    func getIfChanged<T: Decodable & Sendable>(_ type: T.Type, path: String,
                                                etag: String?) async throws -> (T, String?)? {
        var req = try request(path)
        if let etag { req.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        let (data, response) = try await session.data(for: req)
        let http = response as? HTTPURLResponse
        let tag = http?.value(forHTTPHeaderField: "ETag")
        if let etag, http?.statusCode == 304, etag == tag {
            guard http?.value(forHTTPHeaderField: "X-Tot-Instance") == record.instanceId else {
                throw TotError.message(Self.wrongInstance)
            }
            return nil
        }
        try validate(response, data: data)
        let value = try await Self.decode(type, from: data)
        return (value, tag.flatMap { $0.utf8.count <= 128 ? $0 : nil })
    }

    @concurrent nonisolated static func decode<T: Decodable & Sendable>(_ type: T.Type, from data: Data) async throws -> sending T {
        try JSONDecoder().decode(type, from: data)
    }

    func post(_ path: String, _ body: [String: Any]) async throws {
        _ = try await postData(path, body)
    }

    func postResult<T: Decodable & Sendable>(_ path: String, _ body: [String: Any]) async throws -> T {
        try await Self.decode(T.self, from: postData(path, body))
    }

    func postData(_ path: String, _ body: [String: Any]) async throws -> Data {
        let bytes = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await session.data(for: request(path, method: "POST", data: bytes))
        try validate(response, data: data)
        return data
    }

    func upload(_ data: Data, name: String, mime: String) async throws -> Photo {
        var req = try request("/api/photos", method: "POST", data: data, mime: mime)
        req.timeoutInterval = 300
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "%/\\\r\n")
        req.setValue(name.addingPercentEncoding(withAllowedCharacters: allowed), forHTTPHeaderField: "X-Tot-File-Name")
        let (bytes, response) = try await session.data(for: req)
        try validate(response, data: bytes)
        return try JSONDecoder().decode(Photo.self, from: bytes)
    }

    func projectIcon(_ projectId: String, version: String?, environmentId: String? = nil) async throws -> Data {
        let key = (environmentId ?? "") + "\u{0}" + projectId + "\u{0}" + (version ?? "")
        if let cached = projectIcons[key] { return cached }
        var components = URLComponents()
        components.path = "/api/project-icon"
        components.queryItems = [URLQueryItem(name: "projectId", value: projectId)]
        if let environmentId { components.queryItems?.append(URLQueryItem(name: "environmentId", value: environmentId)) }
        guard let path = components.string else { throw TotError.message("Invalid project icon address.") }
        let (data, response) = try await session.data(for: request(path))
        try validate(response, data: data)
        guard data.count <= 8 * 1024 * 1024 else { throw TotError.message("Project icon is too large.") }
        projectIcons[key] = data
        return data
    }

    func media(_ path: String) async throws -> Data {
        let query = path.hasPrefix("/api/agent?") ? URLComponents(string: path)?.queryItems : nil
        let threadAttachment = query.map { items in
            ["threadId", "itemId", "attachmentId"].allSatisfy { name in
                items.contains { $0.name == name && $0.value?.isEmpty == false }
            }
        } ?? false
        guard path.hasPrefix("/api/review/proof?id=") || path.hasPrefix("/api/photo?") || path.hasPrefix("/api/media?") || threadAttachment else {
            throw TotError.message("This attachment address is not supported.")
        }
        let (data, response) = try await session.data(for: request(path))
        try validate(response, data: data)
        guard data.count <= 50 * 1024 * 1024 else { throw TotError.message("This attachment is too large to preview.") }
        return data
    }

    func events(_ receive: @MainActor (Event, Data) async throws -> Void) async throws {
        try await events(path: "/api/events?userMessages=1&delta=1", receive)
    }

    // The main sync feed stays connected on other screens. This subscription
    // is owned by the visible transcript and sends no conversation content.
    func viewMainThread(_ id: String) async {
        guard let thread = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return }
        var delay = 1
        while !Task.isCancelled {
            do {
                try await events(path: "/api/events?chatUpdates=1&viewOnly=1&viewThreadId=\(thread)") { _, _ in }
            } catch {
                if Task.isCancelled { return }
            }
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(delay * 2, 30)
        }
    }

    enum ThreadUpdate: Sendable {
        case history(WorkerTranscript.Page, reset: UUID?)
        case reload(reset: UUID?)
    }

    struct ScopedHistory {
        private struct Header: Decodable {
            let v: Int
            let sequence: Int
            let base: Int?
            let drop: Int?
            let keep: Int?
            let reset: Bool?
        }

        private var sequence: Int?
        private var page: [String: Any] = [:]

        mutating func apply(_ bytes: Data) throws -> (Data, Bool)? {
            let invalid = TotError.message("Thread history changed. Reconnecting…")
            let header = try JSONDecoder().decode(Header.self, from: bytes)
            guard header.v == 1, header.sequence >= 0,
                  let body = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { throw invalid }
            if let sequence, header.sequence <= sequence { return nil }
            var next: [String: Any]
            if let base = header.base {
                guard sequence == base, header.reset != true, body["page"] == nil,
                      let old = page["items"] as? [Any], let replacement = body["items"] as? [Any],
                      let drop = header.drop, drop >= 0, drop <= old.count,
                      let keep = header.keep, keep >= 0, keep <= old.count - drop else { throw invalid }
                if let meta = body["meta"] {
                    guard let fields = meta as? [String: Any], fields["items"] == nil else { throw invalid }
                    next = fields
                } else { next = page }
                next["items"] = Array(old.dropFirst(drop).prefix(keep)) + replacement
            } else {
                guard let full = body["page"] as? [String: Any], full["items"] is [Any] else { throw invalid }
                next = full
            }
            let data = try JSONSerialization.data(withJSONObject: next)
            guard data.count <= 128 * 1024 else { throw invalid }
            page = next
            sequence = header.sequence
            return (data, header.reset == true)
        }
    }

    func threadRefreshes(query: String, projectConversation: Bool = false, workerMessages: Bool = false, working: @escaping @MainActor () -> Bool)
        -> (updates: AsyncStream<ThreadUpdate>, stop: () -> Void) {
        let (updates, wake) = AsyncStream<ThreadUpdate>.makeStream(bufferingPolicy: .bufferingNewest(1))
        var live = false
        var resetID: UUID?
        let view = projectConversation ? "&view=messages" : workerMessages ? "&view=worker-progress&detail=messages" : ""
        let subscription = Task {
            var delay = 1
            while !Task.isCancelled {
                var compact = ScopedHistory()
                do {
                    try await events(path: "/api/agent?threadId=\(query)&updates=1&viewing=1&content=recent&delta=1\(view)") { event, data in
                        guard event == .threadChanged || event == .threadHistory || event == .threadHistoryV1 else { return }
                        live = true
                        delay = 1
                        if event == .threadHistoryV1 {
                            if let (window, reset) = try compact.apply(data) {
                                let page = try await Self.decode(WorkerTranscript.Page.self, from: window)
                                if reset { resetID = UUID() }
                                wake.yield(.history(page, reset: resetID))
                            }
                            return
                        }
                        compact = ScopedHistory()
                        if event == .threadHistory,
                           let page = try? await Self.decode(WorkerTranscript.Page.self, from: data) {
                            wake.yield(.history(page, reset: resetID))
                        } else { wake.yield(.reload(reset: resetID)) }
                    }
                } catch {
                    guard !Task.isCancelled else { return }
                    live = false
                    wake.yield(.reload(reset: resetID))
                    // Older hosts can return history JSON, while external workers have no
                    // Tot-owned stream. Keep the history fallback without probing those hosts.
                    if case .http(let status, _) = error as? TotError, [401, 403, 404, 501].contains(status) { return }
                    if case .message(let message) = error as? TotError, message == Self.notAnEventStream { return }
                    do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                    delay = min(delay * 2, 30)
                }
            }
        }
        let recovery = Task {
            while !Task.isCancelled {
                // Live updates drive the hot path. Periodic reads also repair status or
                // history changes that don't produce a native thread event.
                do { try await Task.sleep(for: .seconds(live ? 20 : working() ? 1 : 5)) } catch { return }
                wake.yield(.reload(reset: resetID))
            }
        }
        wake.onTermination = { _ in subscription.cancel(); recovery.cancel() }
        return (updates, { wake.finish() })
    }

    private static let notAnEventStream = "The backend did not open an event stream."

    private func events(path: String, _ receive: @MainActor (Event, Data) async throws -> Void) async throws {
        var req = try request(path)
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        // The host sends a heartbeat every 25 seconds. A silent connection must reconnect.
        req.timeoutInterval = 65
        let streamConfig = URLSessionConfiguration.ephemeral
        streamConfig.protocolClasses = eventProtocolClasses
        streamConfig.httpShouldSetCookies = false
        streamConfig.urlCache = nil
        let streamSession = URLSession(configuration: streamConfig, delegate: NoRedirectDelegate(), delegateQueue: nil)
        defer { streamSession.invalidateAndCancel() }

        // Opening the stream has its own deadline. The longer idle timeout above is for an open
        // stream, which legitimately waits up to 25 seconds between host heartbeats.
        var openingTimedOut = false
        let deadline = Task {
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
            guard !Task.isCancelled else { return }
            openingTimedOut = true
            streamSession.invalidateAndCancel()
        }
        defer { deadline.cancel() }
        let bytes: URLSession.AsyncBytes
        let response: URLResponse
        do {
            (bytes, response) = try await streamSession.bytes(for: req)
        } catch {
            if openingTimedOut { throw URLError(.timedOut) }
            throw error
        }
        deadline.cancel()
        try validate(response)
        guard (response as? HTTPURLResponse)?.mimeType == "text/event-stream" else {
            throw TotError.message(Self.notAnEventStream)
        }
        try await Self.consumeEvents(bytes, receive: receive)
    }

    // Keep the byte loop for large thread snapshots off the UI actor.
    @concurrent nonisolated static func consumeEvents<Bytes: AsyncSequence & Sendable>(
        _ bytes: Bytes, receive: @MainActor (Event, Data) async throws -> Void
    ) async throws where Bytes.Element == UInt8 {
        var parser = EventStreamParser()
        for try await byte in bytes {
            try Task.checkCancellation()
            // The shared host stream also carries desktop-only events such as agent-terminals.
            if let event = try parser.consume(byte), let kind = Event(rawValue: event.name) {
                try await receive(kind, event.data)
            }
        }
        throw TotError.message("Connection closed. Reconnecting…")
    }
}
