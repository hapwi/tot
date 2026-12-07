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

struct HostUpdateTracker: Equatable, Sendable {
    enum Source: Equatable, Sendable { case persisted, live }

    struct Observation: Equatable, Sendable {
        var clearPersisted = false
        var persistRequest: BackendClient.HostUpdateNotice.Request?
        var scheduleRefresh = false
        var retrySocket = false
    }

    private(set) var current: BackendClient.HostUpdateNotice.Request?
    private(set) var source: Source?
    private(set) var settled: BackendClient.HostUpdateNotice.Request?
    private(set) var needsSnapshot = false
    private(set) var liveObserved = false

    var restoring: Bool { current?.phase == .completed }

    mutating func restorePersisted(_ request: BackendClient.HostUpdateNotice.Request?) {
        current = request?.active == true ? request : nil
        source = current != nil ? .persisted : nil
        settled = nil
        needsSnapshot = false
        liveObserved = false
    }

    mutating func observe(_ notice: BackendClient.HostUpdateNotice, expectedInstanceId: String) -> Observation {
        guard notice.instanceId == expectedInstanceId else { return Observation() }
        liveObserved = true
        if let request = notice.request, request.active {
            if (request == current && source == .live) || request.matches(settled) {
                return Observation()
            }
            current = request
            source = .live
            needsSnapshot = false
            return Observation(persistRequest: request)
        }
        if let request = notice.request, request.phase == .completed, request.matches(current) {
            guard request != current else { return Observation() }
            settled = request
            current = request
            source = .live
            needsSnapshot = true
            return Observation(clearPersisted: true, scheduleRefresh: true, retrySocket: true)
        }
        if let request = notice.request { settled = request }
        current = nil
        source = nil
        needsSnapshot = false
        return Observation(clearPersisted: true)
    }

    mutating func clearStalePersistedIfUnconfirmed() -> Bool {
        guard !liveObserved, source == .persisted else { return false }
        current = nil
        source = nil
        needsSnapshot = false
        return true
    }

    mutating func markSnapshotReceived(forUpdateID id: String) -> Bool {
        guard restoring, current?.id == id else { return false }
        needsSnapshot = false
        return true
    }

    mutating func finishRestoreIfReady(restoredSnapshot: Bool, hostConnected: Bool,
                                       projecting: Bool, conversationReady: Bool) -> Bool {
        guard restoring, !needsSnapshot, !restoredSnapshot, hostConnected, !projecting, conversationReady else {
            return false
        }
        current = nil
        source = nil
        return true
    }

    func title(phase: String, hasConnectionIssue: Bool = false) -> String? {
        guard let update = current,
              !["Paused", "Disconnected", "Pairing required"].contains(phase) else { return nil }
        if update.phase == .completed { return "Restoring your conversation" }
        guard update.active else { return nil }
        if source == .live && update.phase == .installing { return "Updating your Tot host" }
        if phase != "Connected" && (update.phase == .installing || hasConnectionIssue) {
            return "Updating your Tot host"
        }
        return nil
    }
}

enum TranscriptJumpVisibility {
    static func isVisible(landed: Bool, following: Bool, atEnd: Bool, latestIsReadable: Bool?) -> Bool {
        landed && !following && !atEnd && latestIsReadable != true
    }
}
