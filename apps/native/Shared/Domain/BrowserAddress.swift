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
        let loopback = value.range(of: #"^(localhost(?:\.|:|$)|127\.|\[::1\]|0\.0\.0\.0)"#, options: [.regularExpression, .caseInsensitive]) != nil
        let address = explicitWeb ? value : "\(loopback || hostPort || (looksHost && value.range(of: #":[0-9]+"#, options: .regularExpression) != nil) ? "http" : "https")://" + value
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
        let host = url.host?.lowercased() ?? ""
        return host == "localhost" || host.hasSuffix(".localhost") || host == "[::1]" || host == "::1" || host.hasPrefix("127.")
    }
}
