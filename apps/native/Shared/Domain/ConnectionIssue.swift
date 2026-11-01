import Foundation

struct ConnectionIssue: Equatable {
    let title: String
    let guidance: String

    static func describe(_ error: Error) -> Self {
        if let problem = error as? TotError, case .http(let status, _) = problem {
            if status == 401 { return Self(title: "Pairing required", guidance: "This device’s access expired or was revoked. Create a new pairing link on your Tot host.") }
            if status == 403 { return Self(title: "Access restricted", guidance: "Your host is reachable, but this device lacks access. Check its permissions in Machines on the host.") }
            if status >= 500 { return Self(title: "Host needs attention", guidance: "The host responded with an error. Check Tot and its chat service on the host computer, then retry.") }
        }
        if let problem = error as? URLError {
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
