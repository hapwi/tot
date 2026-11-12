import Foundation

enum BrowserAddress {
    static func parse(_ input: String) throws -> URL {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.count <= 8192 else {
            throw TotError.message("Enter a website address or search.")
        }
        let hasScheme = value.range(of: #"^[a-zA-Z][a-zA-Z0-9+.-]*:"#, options: .regularExpression) != nil
        let looksLocal = value.range(of: #"^(localhost|\[[0-9a-fA-F:]+\]|[0-9]+(?:\.[0-9]+){3})(:[0-9]+)?(?:[/?#].*)?$"#, options: .regularExpression) != nil
        let looksHost = value.range(of: #"^[^\s/:]+\.[^\s/:]+(?::[0-9]+)?(?:[/?#].*)?$"#, options: .regularExpression) != nil
        let hostPort = value.range(of: #"^[^/?#:@\s]+:[0-9]+(?:[/?#]|$)"#, options: .regularExpression) != nil
        let explicitWeb = value.lowercased().hasPrefix("https://") || value.lowercased().hasPrefix("http://")
        let scheme = value.split(separator: ":", maxSplits: 1).first.map { $0.lowercased() } ?? ""
        let forbidden = ["about", "blob", "data", "file", "ftp", "javascript", "mailto", "tel", "ssh", "ws", "wss"].contains(scheme)
        if hasScheme && !explicitWeb && (forbidden || (!hostPort && !looksLocal && !looksHost)) {
            throw TotError.message("This browser opens HTTP and HTTPS websites. This address uses another scheme.")
        }
        if !explicitWeb && !looksLocal && !looksHost && !hostPort {
            var search = URLComponents()
            search.scheme = "https"; search.host = "search.brave.com"; search.path = "/search"
            search.queryItems = [URLQueryItem(name: "q", value: value)]
            guard let url = search.url else { throw TotError.message("That search could not be opened.") }
            return url
        }
        guard !value.contains(where: { $0.isWhitespace }) else { throw TotError.message("Remove spaces from the website address.") }
        let host = inputHost(value)
        // 0.0.0.0 is an unspecified bind address and stays HTTP. It is not this phone.
        let localHTTP = isLoopbackHost(host) || isUnspecifiedIPv4(host)
        let address = explicitWeb ? value : "\(localHTTP || hostPort || (looksHost && value.range(of: #":[0-9]+"#, options: .regularExpression) != nil) ? "http" : "https")://" + value
        guard let url = URL(string: address), permits(url),
              url.port == nil || (1...65535).contains(url.port!) else {
            throw TotError.message("Use an HTTP or HTTPS website address without an embedded username or password.")
        }
        return url
    }

    static func permits(_ url: URL) -> Bool {
        ["https", "http"].contains(url.scheme?.lowercased() ?? "") &&
        !(url.host ?? "").isEmpty && url.user == nil && url.password == nil
    }

    /// Exact pairing-scanner Settings URL (`UIApplication.openSettingsURLString`, `app-settings:`).
    /// Other schemes and other `app-settings` resources stay closed.
    static func isPairingSettingsURL(_ url: URL) -> Bool {
        guard let settings = URL(string: "app-settings:") else { return false }
        return url == settings
    }

    static func isLoopback(_ url: URL) -> Bool {
        isLoopbackHost(url.host ?? "")
    }

    /// This phone only: `localhost`, a host ending in `.localhost`, `::1`, or IPv4 127.0.0.0/8.
    private static func isLoopbackHost(_ host: String) -> Bool {
        let name = normalizedHost(host)
        if name == "localhost" || name == "::1" { return true }
        if name.hasSuffix(".localhost") {
            let prefix = name.dropLast(".localhost".count)
            if !prefix.isEmpty && !prefix.hasSuffix(".") { return true }
        }
        let parts = name.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        for (index, part) in parts.enumerated() {
            guard part.allSatisfy({ $0 >= "0" && $0 <= "9" }), let value = Int(part), value <= 255 else { return false }
            if index == 0 && value != 127 { return false }
        }
        return true
    }

    private static func isUnspecifiedIPv4(_ host: String) -> Bool {
        normalizedHost(host) == "0.0.0.0"
    }

    private static func normalizedHost(_ host: String) -> String {
        var name = host.lowercased()
        if name.hasPrefix("["), name.hasSuffix("]"), name.count >= 2 {
            name = String(name.dropFirst().dropLast())
        }
        if name.hasSuffix(".") { name.removeLast() }
        return name
    }

    private static func inputHost(_ value: String) -> String {
        if value.hasPrefix("[") {
            if let end = value.firstIndex(of: "]") {
                return String(value[value.index(after: value.startIndex)..<end])
            }
        }
        let end = value.firstIndex(where: { $0 == ":" || $0 == "/" || $0 == "?" || $0 == "#" }) ?? value.endIndex
        return String(value[..<end])
    }
}

struct HTTPExceptionAllowlist {
    private struct Site: Hashable {
        var host: String
        var port: Int
    }

    private var sites: Set<Site> = []

    mutating func allow(_ url: URL) {
        if let site = Self.site(of: url) { sites.insert(site) }
    }

    func allows(_ url: URL) -> Bool {
        guard let site = Self.site(of: url) else { return false }
        return sites.contains(site)
    }

    private static func site(of url: URL) -> Site? {
        guard url.scheme?.lowercased() == "http", let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        return Site(host: host, port: url.port ?? 80)
    }
}
