import Foundation
import Observation

@MainActor @Observable
final class ProviderLimits {
    struct Snapshot: Codable, Sendable {
        let accounts: [Account], notices: [Notice], links: [External]
        var isEmpty: Bool { accounts.isEmpty && notices.isEmpty }
        struct Notice: Codable, Hashable { let subject, message: String }
        struct External: Codable, Hashable { let label, url: String }
    }
    struct Account: Codable, Identifiable, Sendable {
        let id, label, provider, checkedAt: String
        let plan: String?
        let stale: Bool
        let credits: Int?
        let creditId: String?
        let windows: [Window]
        struct Window: Codable, Identifiable { let id, label: String; let usedPercent: Double; let resetsAt: String? }
    }

    private(set) var snapshot: Snapshot?
    private(set) var notice: String?
    private(set) var busy = false
    private var feed: DesktopLimitsFeed?
    private var read: Task<Void, Never>?
    private var lastRead: Date?
    private var lastAttempt: Date?
    private var restored = false
    private var closed = false
    private let api: BackendClient
    private let cache: URL?
    private var authorized: Bool {
        return api.record.fullControl && (api.record.expiresAt.map { $0 > Date.now.timeIntervalSince1970 * 1000 } ?? true)
    }
    var canRedeem: Bool { authorized && feed == nil && lastRead != nil && notice == nil && !busy }

    init(api: BackendClient) {
        self.api = api
        let record = api.record
        if let host = UUID(uuidString: record.instanceId), let device = UUID(uuidString: record.deviceId),
           let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first {
            cache = dir.appending(path: "provider-limits-\(host)-\(device).json")
        } else { cache = nil }
    }

    func close(forget: Bool = false) {
        closed = true; read?.cancel(); feed?.close()
        if forget { erase() }
    }

    private func erase() {
        snapshot = nil; lastRead = nil
        if let cache { try? FileManager.default.removeItem(at: cache) }
    }

    // Called after the paired host has authenticated. Both entry points share this same read.
    @discardableResult
    func load(fresh: Bool = false) -> Task<Void, Never>? {
        guard !closed else { return nil }
        // The connected host is authoritative. A saved device record may be stale;
        // never use it to deny a live read or to restore data it no longer grants.
        if !restored {
            restored = true
            if authorized, let cache, let data = try? Data(contentsOf: cache), data.count <= 2_000_000 {
                snapshot = try? JSONDecoder().decode(Snapshot.self, from: data)
            }
        }
        if let read { return read }
        guard !busy else { return nil }
        if !fresh, let lastAttempt, Date.now.timeIntervalSince(lastAttempt) < (notice == nil ? 60 : 10) { return nil }
        lastAttempt = .now; busy = true
        read = Task {
            defer { busy = false; read = nil }
            do {
                let data: Data
                if let feed { data = try await feed.read(using: api) }
                else {
                    do {
                        if fresh && authorized { try await api.post("/api/usage/refresh", [:]) }
                        data = try await api.getData("/api/usage/limits")
                    } catch TotError.http(let status, let detail) where authorized && (status == 404 ||
                        (status == 403 && detail == "This device has not been approved for this action.")) {
                        try Task.checkCancellation()
                        let legacy = DesktopLimitsFeed()
                        feed = legacy
                        data = try await legacy.read(using: api)
                    }
                }
                let result = try await BackendClient.decode(Snapshot.self, from: data)
                try Task.checkCancellation()
                guard !closed else { return }
                snapshot = result; lastRead = .now; notice = nil
                if let cache, data.count <= 2_000_000 {
                    try? data.write(to: cache, options: [.atomic, .completeFileProtection])
                }
            } catch {
                guard !Task.isCancelled, !closed else { return }
                if case let .http(code, _) = error as? TotError, [401, 403].contains(code) { erase() }
                if case .http(403, _) = error as? TotError {
                    notice = "On your host, open Settings → Machines and create a Chat and control pairing code for this iPhone."
                } else {
                    notice = error.localizedDescription
                }
            }
        }
        return read
    }

    func redeem(_ account: Account) async {
        guard canRedeem, let credit = account.creditId else { return }
        struct Receipt: Decodable, Sendable { let outcome: String; let warning: String? }
        busy = true
        do {
            let result: Receipt = try await api.postResult("/api/usage/redeem", ["account": account.id, "creditId": credit])
            guard !closed else { return }
            busy = false; lastAttempt = nil
            await load()?.value
            if notice == nil {
                let outcomes = ["reset": "Limits reset.", "nothingToReset": "Limits are already full.", "noCredit": "No reset credits available.", "alreadyRedeemed": "This credit was already used."]
                notice = result.warning ?? outcomes[result.outcome] ?? "The provider processed the request."
            }
        } catch { busy = false; notice = error.localizedDescription }
    }
}
