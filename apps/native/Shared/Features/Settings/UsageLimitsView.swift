import SwiftUI

struct UsageLimitsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @State private var snapshot: Snapshot?
    @State private var desktopFeed: DesktopLimitsFeed?
    @State private var notice: String?
    @State private var busy = false
    @State private var redeeming: Account?
    private struct Snapshot: Decodable, Sendable {
        let accounts: [Account], notices: [Notice], links: [External]
        struct Notice: Decodable, Hashable { let subject, message: String }
        struct External: Decodable, Hashable { let label, url: String }
    }
    private struct Account: Decodable, Identifiable, Sendable {
        let id, label, provider, checkedAt: String
        let plan: String?
        let stale: Bool
        let credits: Int?
        let creditId: String?
        let windows: [Window]
        struct Window: Decodable, Identifiable { let id, label: String; let usedPercent: Double; let resetsAt: String? }
    }
    private struct Receipt: Decodable, Sendable { let outcome: String; let warning: String? }

    var body: some View {
        List {
            if let notice { Section { Text(notice).font(.callout).textSelection(.enabled) } }
            if let snapshot {
                ForEach(snapshot.accounts) { account in
                    Section {
                        ForEach(account.windows) { window in
                            VStack(alignment: .leading, spacing: 6) {
                                LabeledContent(window.label, value: (1 - window.usedPercent / 100).formatted(.percent.precision(.fractionLength(0))) + " remaining")
                                ProgressView(value: 100 - window.usedPercent, total: 100)
                                if let date = window.resetsAt.flatMap(NativeTimestampParser.parse) {
                                    Text("Resets \(date, format: .relative(presentation: .named))").font(.footnote).foregroundStyle(.secondary)
                                }
                            }.padding(.vertical, 4)
                        }
                        if desktopFeed == nil, let credits = account.credits, credits > 0 {
                            Button("Use a reset credit (\(credits) available)") { redeeming = account }
                                .disabled(account.creditId == nil || busy || account.stale)
                        }
                    } header: {
                        Text([account.label, account.plan].compactMap { $0 }.joined(separator: " · "))
                    } footer: {
                        if let date = NativeTimestampParser.parse(account.checkedAt) {
                            Text(account.stale ? "Last known limits · \(date.formatted())" : "Checked \(date.formatted())")
                        }
                    }.listRowBackground(theme.card)
                }
                ForEach(snapshot.notices, id: \.self) { Text("\($0.subject) · \($0.message)").font(.callout) }
                ForEach(snapshot.links, id: \.self) { link in
                    if let url = URL(string: link.url), url.scheme == "https" { Link(link.label, destination: url) }
                }
                if snapshot.accounts.isEmpty && snapshot.notices.isEmpty && snapshot.links.isEmpty {
                    ContentUnavailableView("No reported limits", systemImage: "gauge.with.dots.needle.50percent")
                }
            } else if busy { ProgressView("Reading provider limits…") }
        }.phoneListSurface()
        .navigationTitle("Provider limits")
        .task(id: store.connection?.deviceId) {
            desktopFeed?.close(); desktopFeed = nil; snapshot = nil; notice = nil
            await load()
        }
        .onDisappear { desktopFeed?.close() }
        .refreshable { await load(fresh: true) }
        .toolbar { Button("Refresh limits", systemImage: "arrow.clockwise") { Task { await load(fresh: true) } }.disabled(busy) }
        .confirmationDialog("Use a reset credit?", item: $redeeming) { account in
            Button("Use one credit for \(account.label)") { Task { await redeem(account) } }
        }
    }

    private func load(fresh: Bool = false) async {
        guard !busy, let api = store.api else { return }
        busy = true; defer { busy = false }
        do {
            let result: Snapshot
            if let desktopFeed {
                result = try await BackendClient.decode(Snapshot.self, from: desktopFeed.read(using: api))
            } else {
                do {
                    if fresh { try await api.post("/api/usage/refresh", [:]) }
                    result = try await api.get("/api/usage/limits")
                } catch TotError.http(let status, let detail) where status == 404 ||
                    (status == 403 && detail == "This device has not been approved for this action.") {
                    let fullAccess = ["read", "chat:write", "settings:write", "agents:operate", "approvals:answer", "t3:connect", "work:manage"]
                    guard fullAccess.allSatisfy(api.record.scopes.contains) else {
                        throw TotError.message("To see account limits, pair this iPhone with a full-control invitation from your Tot host.")
                    }
                    let feed = DesktopLimitsFeed()
                    desktopFeed = feed
                    result = try await BackendClient.decode(Snapshot.self, from: feed.read(using: api))
                }
            }
            guard store.api === api, !Task.isCancelled else { return }
            snapshot = result; notice = nil
        } catch {
            guard store.api === api, !Task.isCancelled else { return }
            notice = error.localizedDescription
        }
    }

    private func redeem(_ account: Account) async {
        guard !busy, let api = store.api, let credit = account.creditId else { return }
        busy = true
        do {
            let result: Receipt = try await api.postResult("/api/usage/redeem", ["account": account.id, "creditId": credit])
            busy = false
            await load()
            if notice == nil {
                let outcomes = ["reset": "Limits reset.", "nothingToReset": "These limits already have their full balance.",
                                "noCredit": "No reset credits are available.", "alreadyRedeemed": "This credit was already used."]
                notice = result.warning ?? outcomes[result.outcome] ?? "The provider processed the request."
            }
        } catch { busy = false; notice = error.localizedDescription }
    }
}
