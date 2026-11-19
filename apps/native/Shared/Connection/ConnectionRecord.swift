import Foundation

struct ConnectionRecord: Codable, Sendable {
    let endpoint: String
    let instanceId: String
    let origin: String
    let deviceId: String
    let accessToken: String
    let expiresAt: Double?
    let scopes: [String]

    var fullControl: Bool {
        ["read", "chat:write", "settings:write", "agents:operate", "approvals:answer", "t3:connect", "work:manage"].allSatisfy(scopes.contains)
    }

    var canChat: Bool { scopes.contains("chat:write") }
    var canAnswer: Bool { scopes.contains("approvals:answer") }

    static func secureOrigin(_ text: String) throws -> URL {
        guard let url = URL(string: text), let host = url.host,
              url.scheme == "https", !host.isEmpty,
              url.user == nil, url.password == nil,
              url.path.isEmpty || url.path == "/",
              url.query == nil, url.fragment == nil else {
            throw TotError.message("Use the backend’s exact HTTPS origin, without a path or credentials.")
        }
        return url
    }

    /// `scheme://host[:port]` in the form the host and browsers use for an origin, so two spellings
    /// of the same HTTPS origin compare equal.
    static func canonicalOrigin(_ text: String) throws -> String {
        let url = try secureOrigin(text)
        guard let host = url.host?.lowercased() else { throw TotError.message("The address has no host name.") }
        let name = host.contains(":") ? "[\(host)]" : host
        let port = url.port.map { $0 == 443 ? "" : ":\($0)" } ?? ""
        return "https://" + name + port
    }
}
