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
                .padding(10)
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
                    ProviderMark(driver: account.provider, size: 20)
                        .frame(width: 24, height: 24).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(account.label).font(.tot(.subheadline, weight: .semibold))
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
            .padding(10)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.usage.account")
    }

    private func creditBalance(_ credits: Int) -> some View {
        Text(credits == 1 ? "1 reset credit available" : "\(credits) reset credits available")
            .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
    }

    private var useCreditButton: some View {
        Button(action: redeem) {
            Text("Use credit").font(.tot(.caption, weight: .semibold))
                .padding(.horizontal, 9).padding(.vertical, 5)
                .background(theme.activityHeader, in: .capsule)
                .frame(minHeight: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!canRedeem)
        .opacity(canRedeem ? 1 : 0.5)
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
            .font(.tot(.footnote, weight: .medium))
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
