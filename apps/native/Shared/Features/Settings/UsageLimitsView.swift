import Charts
import SwiftUI

struct UsageLimitsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(TotStore.self) private var store
    @State private var redeeming: ProviderLimits.Account?
    @State private var showSpinner = false

    private var activeHost: String? {
        guard scenePhase == .active, !store.restoredSnapshot else { return nil }
        return store.connection?.deviceId
    }

    var body: some View {
        Group {
            if let limits = store.limits {
                if let snapshot = limits.snapshot, !snapshot.isEmpty {
                    let freshness = Freshness(snapshot.accounts, lastKnown: limits.isLastKnown)
                    ActivityDrawerContent {
                        if let caption = freshness.caption {
                            caption.font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 4)
                        }
                        ForEach(snapshot.accounts) { account in
                            UsageAccountCard(account: account, showStaleDate: freshness.mixed, canRedeem: limits.canRedeem) {
                                redeeming = account
                            }
                        }
                        ForEach(snapshot.notices, id: \.self) { notice in
                            usageNotice("\(notice.subject) · \(notice.message)")
                        }
                        if let notice = limits.notice { usageNotice(notice) }
                    }
                    .refreshable { await limits.load(fresh: true)?.value }
                } else if let notice = limits.notice {
                    ContentUnavailableView { Label("Limits unavailable", systemImage: "chart.line.uptrend.xyaxis") }
                        description: { Text(notice) } actions: { Button("Try again") { limits.load(fresh: true) }.disabled(limits.busy) }
                } else if limits.snapshot != nil {
                    ContentUnavailableView("No reported limits", systemImage: "gauge.with.dots.needle.50percent")
                } else if store.restoredSnapshot {
                    ContentUnavailableView("Waiting for host", systemImage: "network", description: Text("Limits will appear when your iPhone reconnects."))
                } else if showSpinner {
                    ProgressView().accessibilityLabel("Loading provider limits")
                } else { Color.clear }
            } else { ContentUnavailableView("Host unavailable", systemImage: "network.slash") }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { theme.activityPanel.ignoresSafeArea() }
        .navigationTitle("Provider limits").inlineNavigationTitle()
        .task(id: store.connection?.deviceId) {
            do { try await Task.sleep(for: .milliseconds(250)); showSpinner = true } catch { }
        }
        .task(id: activeHost) {
            guard activeHost != nil, let limits = store.limits else { return }
            // Like desktop, read the host snapshot again while visible. Only an explicit refresh probes providers.
            while !Task.isCancelled {
                await limits.load()?.value
                do { try await Task.sleep(for: .seconds(20)) } catch { return }
            }
        }
        .toolbar {
            PhoneToolbarActions {
                Button { store.limits?.load(fresh: true) } label: {
                    PhoneToolbarSymbol(title: "Refresh limits", name: "arrow.clockwise")
                }.disabled(store.limits?.busy != false || store.restoredSnapshot)
            }
        }
        .confirmationDialog("Use a reset credit?", item: $redeeming) { account in
            Button("Use one credit for \(account.label)") { Task { await store.limits?.redeem(account) } }
        }
    }

    private func usageNotice(_ message: String) -> some View {
        ActivityDrawerCard {
            Text(message).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 6)
        }
    }
}

private struct UsageAccountCard: View {
    @Environment(\.conversationTheme) private var theme
    let account: ProviderLimits.Account
    let showStaleDate: Bool
    let canRedeem: Bool
    let redeem: () -> Void

    var body: some View {
        ActivityDrawerCard {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .top, spacing: 10) {
                    ProviderMark(driver: account.provider, size: 26)
                        .frame(width: 32, height: 32).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(account.label).font(.headline)
                            .accessibilityAddTraits(.isHeader)
                        if let plan = account.plan, !plan.isEmpty {
                            Text(plan).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                        }
                        if account.stale, showStaleDate, let date = NativeTimestampParser.parse(account.checkedAt) {
                            Text("Last known limits · \(date, format: .relative(presentation: .named))")
                                .font(.tot(.caption2)).foregroundStyle(theme.mutedForeground)
                        }
                    }
                }
                ForEach(account.windows) { window in UsageWindowMeter(window: window) }
                if account.windows.isEmpty {
                    Text("No usage windows reported yet.").font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                }
                if let credits = account.credits, credits > 0, account.creditId != nil, !account.stale {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) {
                            creditBalance(credits).fixedSize()
                            Spacer(minLength: 4)
                            useCreditButton.fixedSize()
                        }
                        VStack(alignment: .leading, spacing: 0) {
                            creditBalance(credits)
                            useCreditButton
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .foregroundStyle(theme.foreground)
            .padding(.vertical, 6)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.usage.account")
    }

    private func creditBalance(_ credits: Int) -> some View {
        Text(credits == 1 ? "1 reset credit available" : "\(credits) reset credits available")
            .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
    }

    private var useCreditButton: some View {
        Button("Use credit", action: redeem)
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
        .disabled(!canRedeem)
        .accessibilityLabel("Use a reset credit")
    }
}

private struct UsageWindowMeter: View {
    @Environment(\.conversationTheme) private var theme
    let window: ProviderLimits.Account.Window

    var body: some View {
        let remaining = min(100, max(0, 100 - window.usedPercent))
        let ink = remaining <= 10 ? theme.destructive : remaining <= 25 ? theme.waiting : theme.settled
        let amount = (remaining / 100).formatted(.percent.precision(.fractionLength(0)))
        let reset = window.resetsAt.flatMap(NativeTimestampParser.parse)
        let waitingForReset = reset.map { $0 <= .now } ?? false
        VStack(alignment: .leading, spacing: 5) {
            LabeledContent {
                if waitingForReset {
                    Text("Waiting for a post-reset reading").foregroundStyle(theme.mutedForeground)
                } else {
                    Text("\(amount) remaining").monospacedDigit().foregroundStyle(ink)
                }
            } label: {
                Text(window.label).foregroundStyle(theme.foreground)
            }
            .font(.subheadline.weight(.medium))
            if !waitingForReset {
                ProgressView(value: remaining, total: 100)
                    .tint(ink).accessibilityHidden(true)
                if let reset {
                    Text("Resets \(reset, format: .relative(presentation: .named))")
                        .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// One freshness caption for the page. Current accounts report the oldest check among them; when every
/// account is showing last known limits, the caption says so. Stale accounts beside current ones keep
/// their own date because it differs from the page caption.
private struct Freshness {
    let checked: Date?
    let lastKnown: Date?
    let mixed: Bool

    init(_ accounts: [ProviderLimits.Account], lastKnown: Bool) {
        func oldest(_ stale: Bool) -> Date? {
            accounts.filter { (lastKnown || $0.stale) == stale }.compactMap { NativeTimestampParser.parse($0.checkedAt) }.min()
        }
        checked = oldest(false)
        self.lastKnown = oldest(true)
        mixed = !lastKnown && accounts.contains(where: \.stale) && accounts.contains(where: { !$0.stale })
    }

    var caption: Text? {
        if let checked { return Text("Checked \(checked, format: .relative(presentation: .named))") }
        if let lastKnown, !mixed { return Text("Last known limits · \(lastKnown, format: .relative(presentation: .named))") }
        return nil
    }
}

fileprivate struct TokenUsage: Decodable, Sendable {
    struct Day: Decodable, Sendable {
        let day: String
        let tokens: Int
    }
    struct Model: Decodable, Sendable {
        let provider, model: String
        let tokens: Int
    }
    struct Period: Decodable, Sendable {
        let trend: [Day]
        let tokens: Int
        let models: [Model]
    }
    let readable, refreshing, partial: Bool
    let streak, best, active, sessions: Int
    let days: [Day]
    let ranges: [Period]
}

extension TotStore {
    var usageClient: BackendClient? {
        guard phase == "Connected", !restoredSnapshot, connection?.fullControl == true else { return nil }
        return api
    }
}

@MainActor @Observable
final class TokenUsageSnapshot {
    fileprivate private(set) var summary: TokenUsage?
    private(set) var failed = false
    private var loading = false
    private var lastUpdate: ContinuousClock.Instant?

    func load(_ api: BackendClient, force: Bool = false) async {
        guard !loading else { return }
        if !force, let lastUpdate, lastUpdate.duration(to: .now) < .seconds(summary?.refreshing == true ? 5 : 60) {
            return
        }
        loading = true
        defer { loading = false }
        do {
            let result: TokenUsage = try await api.get("/api/usage/sidebar")
            guard result.ranges.count == 3 else { failed = true; return }
            summary = result
            lastUpdate = .now
            failed = false
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}

struct TokenUsageView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scene
    @Environment(\.dynamicTypeSize) private var textSize
    var openUsage: (() -> Void)?
    @State private var selection = 1

    private var client: BackendClient? { scene == .active ? store.usageClient : nil }
    private var summary: TokenUsage? { client == nil ? nil : store.usageSnapshot.summary }
    private var failed: Bool { store.usageSnapshot.failed }

    var body: some View {
        Group {
            if let openUsage {
                Button(action: openUsage) {
                    HStack(spacing: 15) {
                        Image(systemName: "chart.bar").frame(width: 25)
                        Text("Usage")
                        Spacer(minLength: 0)
                        if let summary, summary.readable, !textSize.isAccessibilitySize {
                            let period = summary.ranges[1]
                            HStack(spacing: 12) {
                                VStack(alignment: .trailing, spacing: 1) {
                                    Text(period.tokens, format: .number.notation(.compactName))
                                        .font(.body.weight(.semibold).monospacedDigit())
                                    Text("28 days").font(.caption).foregroundStyle(.secondary)
                                }
                                .fixedSize()
                                sidebarTrend(period)
                                    .frame(maxWidth: 110, maxHeight: 30)
                            }
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(failed ? "Last known tokens, 28 days" : summary.partial ? "Partial tokens, 28 days" : "Tokens, 28 days")
                            .accessibilityValue(period.tokens.formatted())
                        }
                    }
                    .font(.title3.weight(.medium))
                    .padding(.horizontal, 10)
                    .frame(minHeight: 56)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Open usage and provider limits")
                .accessibilityIdentifier("tot.channels.usage")
            } else {
                List {
                    if let summary, summary.readable {
                        Section {
                            Picker("Period", selection: $selection) {
                                Text("7 days").tag(0)
                                Text("28 days").tag(1)
                                Text("All time").tag(2)
                            }.pickerStyle(.segmented)
                            graph(summary, index: selection)
                            ForEach(Array(summary.ranges[selection].models.enumerated()), id: \.offset) { _, model in
                                LabeledContent {
                                    Text(model.tokens, format: .number.notation(.compactName))
                                } label: {
                                    Text(model.model)
                                    Text(model.provider)
                                }
                            }
                        }
                        Section("Activity · All time") {
                            history(summary.days)
                            LabeledContent("Sessions", value: summary.sessions.formatted())
                            LabeledContent("Active days", value: summary.active.formatted())
                            LabeledContent("Current streak", value: summary.streak.formatted())
                            LabeledContent("Longest streak", value: summary.best.formatted())
                        }
                    } else if client == nil || failed || summary != nil {
                        Text(summary?.refreshing == true ? "Refreshing usage…" : "Token usage unavailable")
                            .foregroundStyle(.secondary)
                    } else { ProgressView("Loading usage…") }
                    NavigationLink("Provider limits") { UsageLimitsView() }
                }
                .phoneListSurface()
                .navigationTitle("Usage").inlineNavigationTitle()
                .refreshable { if let client { await store.usageSnapshot.load(client, force: true) } }
            }
        }
        .task(id: client.map(ObjectIdentifier.init)) {
            guard let client else { return }
            let snapshot = store.usageSnapshot
            while !Task.isCancelled {
                await snapshot.load(client)
                do { try await Task.sleep(for: .seconds(snapshot.summary?.refreshing == true ? 5 : 60)) }
                catch { return }
            }
        }
    }

    private func sidebarTrend(_ period: TokenUsage.Period) -> some View {
        Canvas { context, size in
            let days = period.trend
            guard let peak = days.map(\.tokens).max(), peak > 0 else { return }
            let step = size.width / CGFloat(days.count)
            let bar = max(1, step * 0.68)
            for (index, day) in days.enumerated() {
                let height = max(2, size.height * CGFloat(day.tokens) / CGFloat(peak))
                let rect = CGRect(x: CGFloat(index) * step, y: size.height - height, width: bar, height: height)
                context.fill(Path(roundedRect: rect, cornerRadius: bar / 2),
                             with: .color(day.tokens > 0 ? .blue : .secondary.opacity(0.35)))
            }
        }
        .accessibilityHidden(true)
    }

    private func history(_ days: [TokenUsage.Day]) -> some View {
        let peak = Double(max(1, days.map(\.tokens).max() ?? 0))
        return VStack(alignment: .leading) {
            Text("Last 21 weeks").font(.caption).foregroundStyle(.secondary)
            GeometryReader { proxy in
                let width = max(1, (proxy.size.width - 60) / 21)
                LazyHGrid(rows: Array(repeating: GridItem(.fixed(10), spacing: 3), count: 7), spacing: 3) {
                    ForEach(days, id: \.day) { day in
                        RoundedRectangle(cornerRadius: 2)
                            .fill(day.tokens > 0 ? Color.accentColor.opacity(0.2 + 0.8 * sqrt(Double(day.tokens) / peak)) : Color.secondary.opacity(0.12))
                            .frame(width: width, height: 10)
                            .accessibilityElement()
                            .accessibilityLabel(day.day)
                            .accessibilityValue("\(day.tokens.formatted()) tokens")
                    }
                }
            }
            .frame(height: 88)
        }
    }

    private func trend(_ period: TokenUsage.Period) -> some View {
        Chart(period.trend, id: \.day) { day in
            BarMark(x: .value("Date", day.day), y: .value("Tokens", day.tokens))
                .foregroundStyle(Color.accentColor).cornerRadius(2)
        }
        .chartXAxis(.hidden).chartYAxis(.hidden)
    }

    private func graph(_ summary: TokenUsage, index: Int) -> some View {
        let period = summary.ranges[index]
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(period.tokens, format: .number.notation(.compactName)).font(.headline)
                Text("tokens").font(.subheadline)

            }
            trend(period).frame(height: 120)
            if failed || summary.partial || summary.refreshing {
                Text(failed ? "Last known usage" : summary.refreshing ? "Refreshing…" : "Partial usage")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }.padding(.vertical, 4).contentShape(.rect)
    }
}
