import SwiftUI

struct ConversationVisualView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let card: ConversationVisual
    @State private var showSettings = false
    @State private var routineID: String?
    @State private var loadFailed = false
    @State private var retry = 0

    private var title: String { card.kind == .usage ? "Provider limits" : "Routines" }
    private var icon: String { card.kind == .usage ? "gauge.with.dots.needle.50percent" : "calendar.badge.clock" }

    var body: some View {
        if let image = card.image {
            imageStatus(image)
        } else if let html = card.html {
            InlineHTMLVisual(reference: html)
                .id(html.attachmentId)
        } else if card.kind == .html {
            Group {
                if let lookup = card.lookup, !loadFailed {
                    ProgressView("Loading visualization…")
                        .task(id: ReadIdentity(lookup: lookup, retry: retry)) {
                            do { try await store.loadVisual(lookup) }
                            catch { if !Task.isCancelled { loadFailed = true } }
                        }
                } else {
                    Text("This visualization is unavailable.").foregroundStyle(.secondary)
                    if card.lookup != nil {
                        Button("Retry") { retry += 1; loadFailed = false }
                            .frame(minHeight: 44)
                    }
                }
            }
            .font(.tot(.subheadline))
            .accessibilityIdentifier("tot.visual.html")
        } else {
            VStack(alignment: .leading, spacing: 12) {
                Label(title, systemImage: icon)
                    .font(.tot(.headline)).accessibilityAddTraits(.isHeader)
                if let usage = card.usage {
                    usageContent(usage)
                } else if let routines = card.routines {
                    routineContent(routines)
                } else if card.lookup != nil && !loadFailed {
                    ProgressView("Loading \(title.lowercased())").font(.tot(.subheadline))
                } else {
                    Text("This report is unavailable.").font(.tot(.subheadline)).foregroundStyle(.secondary)
                    if card.lookup != nil {
                        Button("Retry") { retry += 1 }.frame(minHeight: 44)
                    }
                }
                Button(card.kind == .usage ? "Open provider limits" : "Manage routines") {
                    routineID = nil
                    showSettings = true
                }
                .font(.tot(.subheadline, weight: .medium))
                .frame(minHeight: 44)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(theme.card, in: .rect(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.border, lineWidth: 1).allowsHitTesting(false) }
            .accessibilityIdentifier("tot.visual.\(card.kind.rawValue)")
            .task(id: ReadIdentity(lookup: card.lookup, retry: retry)) {
                guard let lookup = card.lookup else { return }
                loadFailed = false
                do { try await store.loadVisual(lookup) }
                catch { if !Task.isCancelled { loadFailed = true } }
            }
            .sheet(isPresented: $showSettings) {
                NavigationStack {
                    Group {
                        if card.kind == .usage { UsageLimitsView() } else { NativeRoutines(routineID: routineID) }
                    }
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { showSettings = false } } }
                }.sheetSizing(expandable: true, openingHeight: .large)
            }
        }
    }

    private struct ReadIdentity: Equatable {
        let lookup: ConversationVisual.Lookup?
        let retry: Int
    }

    @ViewBuilder
    private func usageContent(_ usage: ConversationVisual.Usage) -> some View {
        if let date = NativeTimestampParser.parse(usage.checkedAt) {
            let reset = usage.firstResetAt.map(Date.init(timeIntervalSince1970:))
            let historical = Date.now.timeIntervalSince(date) >= 600 || reset.map { $0 <= .now } == true
            timestamp(date, label: historical ? "Snapshot from" : "Checked")
        }
        if usage.pools.isEmpty && usage.notices.isEmpty && usage.links.isEmpty {
            Text("No reported subscription limits.").font(.tot(.subheadline)).foregroundStyle(.secondary)
        }
        ForEach(usage.pools) { pool in
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    ProviderMark(driver: pool.id)
                    Text(pool.label).font(.tot(.subheadline, weight: .medium))
                }
                ForEach(pool.windows) { window in
                    let remaining = min(100, max(0, window.remaining))
                    VStack(alignment: .leading, spacing: 4) {
                        LabeledContent(window.label, value: (remaining / 100).formatted(.percent.precision(.fractionLength(0))) + " remaining")
                            .font(.tot(.subheadline))
                        ProgressView(value: remaining, total: 100).accessibilityHidden(true)
                        if let reset = window.nextResetAt {
                            timestamp(Date(timeIntervalSince1970: reset), label: "Reset time")
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
        ForEach(usage.notices, id: \.self) { notice in
            Text("\(notice.subject) · \(notice.message)").font(.tot(.caption)).foregroundStyle(.secondary)
        }
        ForEach(usage.links, id: \.self) { link in
            if let url = URL(string: link.url), url.scheme == "https" {
                Link(link.label, destination: url).font(.tot(.subheadline)).frame(minHeight: 44)
            }
        }
    }

    @ViewBuilder
    private func routineContent(_ routines: ConversationVisual.Routines) -> some View {
        if let date = NativeTimestampParser.parse(routines.checkedAt) { timestamp(date, label: "Checked") }
        if routines.entries.isEmpty {
            Text("No routines in this report.").font(.tot(.subheadline)).foregroundStyle(.secondary)
        } else {
            ForEach(routines.entries) { routine in
                Button {
                    routineID = routine.id
                    showSettings = true
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: routine.enabled ? "calendar" : "pause.circle")
                            .foregroundStyle(.secondary).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(routine.title).font(.tot(.subheadline, weight: .medium))
                            if let timing = routine.timing {
                                Text(timing).font(.tot(.caption)).foregroundStyle(.secondary)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary).accessibilityHidden(true)
                    }
                    .frame(minHeight: 44)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Opens the live routine and its controls")
            }
            if routines.total > routines.entries.count {
                Text("Showing \(routines.entries.count) of \(routines.total)")
                    .font(.tot(.caption)).foregroundStyle(.secondary)
            }
        }
    }

    private func timestamp(_ date: Date, label: String) -> some View {
        Text("\(label) \(date, format: .dateTime.month().day().hour().minute())")
            .font(.tot(.caption)).foregroundStyle(.secondary)
    }

    private func imageStatus(_ image: ConversationVisual.Image) -> some View {
        let label: String
        let symbol: String
        switch image.status {
        case .pending: label = "Preparing image"; symbol = "photo"
        case .running: label = "Creating image"; symbol = "photo"
        case .completed: label = "Image generated"; symbol = "checkmark.circle"
        case .failed: label = "Image generation failed"; symbol = "exclamationmark.triangle"
        case .cancelled: label = "Image generation stopped"; symbol = "photo"
        }
        return HStack(spacing: 10) {
            Image(systemName: symbol).foregroundStyle(image.status == .failed ? theme.destructive : .secondary)
                .accessibilityHidden(true)
            Text(label).font(.tot(.subheadline, weight: .medium))
            Text(image.personaName ?? "Tot").font(.tot(.caption)).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(image.status.active ? theme.card : .clear, in: .rect(cornerRadius: 12))
        .overlay {
            if image.status.active && !reduceMotion {
                TimelineView(.animation(minimumInterval: 1.0 / 30)) { tick in
                    GeometryReader { geometry in
                        let phase = tick.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2) / 2
                        LinearGradient(colors: [.clear, .primary.opacity(0.07), .clear], startPoint: .leading, endPoint: .trailing)
                            .offset(x: geometry.size.width * (phase * 2 - 1))
                    }
                }
                .clipShape(.rect(cornerRadius: 12))
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("tot.visual.image")
    }
}
