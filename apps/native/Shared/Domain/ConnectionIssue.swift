import Foundation

struct ConnectionIssue: Equatable {
    let title: String
    let guidance: String

    static func conversationTitle(threadCurrent: Bool, hasThreadWindow: Bool, hostConnected: Bool,
                                  restoredSnapshot: Bool, writeReady: Bool, issue: Self?) -> String? {
        if threadCurrent { return nil }
        if !hostConnected, let issue { return issue.title }
        if restoredSnapshot && writeReady { return nil }
        if !hostConnected || restoredSnapshot { return issue?.title ?? "Reconnecting to Tot" }
        return hasThreadWindow ? "Syncing conversation…" : nil
    }

    static func describe(_ error: Error, endpoint: String?) -> Self {
        if let problem = error as? TotError, case .http(let status, _) = problem {
            if status == 401 { return Self(title: "Pairing required", guidance: "This device’s access expired or was revoked. Create a new pairing link on your Tot host.") }
            if status == 403 { return Self(title: "Access restricted", guidance: "Your host is reachable, but this device lacks access. Check its permissions in Machines on the host.") }
            if status >= 500 { return Self(title: "Host needs attention", guidance: "The host responded with an error. Check Tot and its chat service on the host computer, then retry.") }
        }
        if let problem = error as? URLError {
            let tailnet = endpoint.flatMap { URL(string: $0)?.host() }?
                .lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")).hasSuffix(".ts.net") == true
            if tailnet, [URLError.cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .timedOut].contains(problem.code) {
                return Self(title: "Tailscale host unavailable", guidance: "Check that Tailscale is connected on this device and that Tot is running on the host. Tot will keep retrying your saved address.")
            }
            switch problem.code {
            case .notConnectedToInternet, .networkConnectionLost:
                return Self(title: "Network unavailable", guidance: "Check this device’s network and private connection to your Tot host. Reconnection is automatic.")
            case .cannotFindHost, .dnsLookupFailed:
                return Self(title: "Host address unavailable", guidance: "Check that your saved host address and private network are available.")
            case .cannotConnectToHost, .timedOut:
                return Self(title: "Host unavailable", guidance: "Your host may be asleep, offline, or unreachable. Wake it and check the private network and Tot service.")
            case .serverCertificateUntrusted, .secureConnectionFailed, .serverCertificateHasBadDate:
                return Self(title: "Secure connection failed", guidance: "Check the host’s HTTPS certificate and the date on both devices. Tot will keep your saved connection.")
            default: break
            }
        }
        return Self(title: "Connection interrupted", guidance: "Tot will retry automatically. Your saved conversation and draft are retained.")
    }
}
