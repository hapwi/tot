import Foundation

@MainActor
final class BackendClient {
    let record: ConnectionRecord
    private var projectIcons: [String: Data] = [:]
    private let session: URLSession

    init(record: ConnectionRecord, configuration: URLSessionConfiguration = .ephemeral) {
        self.record = record
        let config = configuration
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.timeoutIntervalForRequest = 45
        session = URLSession(configuration: config, delegate: NoRedirectDelegate(), delegateQueue: nil)
    }

    func close() { session.invalidateAndCancel() }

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
            throw TotError.message("The response belongs to a different Tot instance. Pair again.")
        }
    }

    func get<T: Decodable & Sendable>(_ path: String) async throws -> T {
        let data = try await getData(path)
        return try await Self.decode(T.self, from: data)
    }

    func getData(_ path: String) async throws -> Data {
        let (data, response) = try await session.data(for: request(path))
        try validate(response, data: data)
        return data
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

    func projectIcon(_ projectId: String, version: String?) async throws -> Data {
        let key = projectId + "\u{0}" + (version ?? "")
        if let cached = projectIcons[key] { return cached }
        var components = URLComponents()
        components.path = "/api/project-icon"
        components.queryItems = [URLQueryItem(name: "projectId", value: projectId)]
        guard let path = components.string else { throw TotError.message("Invalid project icon address.") }
        let (data, response) = try await session.data(for: request(path))
        try validate(response, data: data)
        guard data.count <= 8 * 1024 * 1024 else { throw TotError.message("Project icon is too large.") }
        projectIcons[key] = data
        return data
    }

    func media(_ path: String) async throws -> Data {
        guard path.hasPrefix("/api/photo?") || path.hasPrefix("/api/media?") else {
            throw TotError.message("This attachment address is not supported.")
        }
        let (data, response) = try await session.data(for: request(path))
        try validate(response, data: data)
        guard data.count <= 50 * 1024 * 1024 else { throw TotError.message("This attachment is too large to preview.") }
        return data
    }

    func events(_ receive: @MainActor (String, Data) async throws -> Void) async throws {
        var req = try request("/api/events")
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        // The host sends a heartbeat every 25 seconds. A silent connection must reconnect.
        req.timeoutInterval = 65
        let streamConfig = URLSessionConfiguration.ephemeral
        streamConfig.httpShouldSetCookies = false
        streamConfig.urlCache = nil
        let streamSession = URLSession(configuration: streamConfig, delegate: NoRedirectDelegate(), delegateQueue: nil)
        defer { streamSession.invalidateAndCancel() }
        let (bytes, response) = try await streamSession.bytes(for: req)
        try validate(response)
        guard (response as? HTTPURLResponse)?.mimeType == "text/event-stream" else {
            throw TotError.message("The backend did not open an event stream.")
        }
        try await Self.consumeEvents(bytes, receive: receive)
    }

    // Keep the byte loop for large thread snapshots off the UI actor.
    @concurrent private nonisolated static func consumeEvents(
        _ bytes: URLSession.AsyncBytes, receive: @MainActor (String, Data) async throws -> Void
    ) async throws {
        var parser = EventStreamParser()
        for try await byte in bytes {
            try Task.checkCancellation()
            if let event = try parser.consume(byte) { try await receive(event.name, event.data) }
        }
        throw TotError.message("Connection closed. Reconnecting…")
    }
}
