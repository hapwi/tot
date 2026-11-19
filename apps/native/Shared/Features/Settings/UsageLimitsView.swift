import SwiftUI

struct UsageLimitsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @State private var redeeming: ProviderLimits.Account?
    @State private var showSpinner = false

    var body: some View {
        Group {
            if let limits = store.limits {
                if let snapshot = limits.snapshot, !snapshot.isEmpty {
                    List {
                        ForEach(snapshot.accounts) { account in
                            Section {
                                ForEach(account.windows) { window in
                                    let remaining = min(100, max(0, 100 - window.usedPercent))
                                    VStack(alignment: .leading, spacing: 6) {
                                        LabeledContent(window.label, value: (remaining / 100).formatted(.percent.precision(.fractionLength(0))) + " remaining")
                                        ProgressView(value: remaining, total: 100).accessibilityHidden(true)
                                        if let date = window.resetsAt.flatMap(NativeTimestampParser.parse) {
                                            Text("Resets \(date, format: .relative(presentation: .named))").font(.footnote).foregroundStyle(.secondary)
                                        }
                                    }.padding(.vertical, 4).accessibilityElement(children: .combine)
                                }
                                if limits.canRedeem, let credits = account.credits, credits > 0, account.creditId != nil, !account.stale {
                                    Button("Use a reset credit (\(credits) available)") { redeeming = account }
                                }
                            } header: {
                                HStack(alignment: .top, spacing: 8) {
                                    ProviderMark(driver: account.provider)
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text([account.label, account.plan].compactMap { $0 }.joined(separator: " · "))
                                            .accessibilityAddTraits(.isHeader)
                                        if let date = NativeTimestampParser.parse(account.checkedAt) {
                                            Group {
                                                if account.stale { Text("Last known limits · \(date, format: .relative(presentation: .named))") }
                                                else { Text("Checked \(date, format: .relative(presentation: .named))") }
                                            }
                                            .font(.tot(.caption2))
                                            .foregroundStyle(.secondary)
                                        }
                                    }
                                }.textCase(nil)
                            }.listRowBackground(theme.card)
                        }
                        Section {
                            ForEach(snapshot.notices, id: \.self) { Text("\($0.subject) · \($0.message)").font(.callout) }
                            ForEach(snapshot.links, id: \.self) { link in
                                if let url = URL(string: link.url), url.scheme == "https" { Link(link.label, destination: url) }
                            }
                            if let notice = limits.notice { Text(notice).font(.callout) }
                        }.listRowBackground(theme.card)
                    }.phoneListSurface().refreshable { await limits.load(fresh: true)?.value }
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
        .background(theme.background)
        .navigationTitle("Provider limits").inlineNavigationTitle()
        .task(id: store.connection?.deviceId) {
            if !store.restoredSnapshot { store.limits?.load() }
            do { try await Task.sleep(for: .milliseconds(250)); showSpinner = true } catch { }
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
}
