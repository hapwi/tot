import SwiftUI

/// Read only the host's numeric report for the conversation being viewed.
struct ContextButton: View {
    var worker: WorkerReference?
    @State private var showing = false

    var body: some View {
        Button { showing = true } label: {
            Label("Context", systemImage: "chart.pie").labelStyle(.iconOnly)
                .frame(minWidth: 44, minHeight: 44)
        }
        .buttonStyle(.plain)
        .sheet(isPresented: $showing) { ContextReportSheet(worker: worker) }
    }
}

struct ContextReportSheet: View {
    let worker: WorkerReference?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ContextReportView(path: worker.map { "/api/agent?threadId=\(WorkerThreadCache.query($0))&view=context" }
                              ?? "/api/messages?view=context")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}

private struct ContextReportView: View {
    private struct Report: Decodable, Sendable {
        struct Category: Decodable, Sendable {
            struct Detail: Decodable, Sendable {
                let label: String
                let count, tokens: Int
            }
            let label: String
            let tokens: Int
            let estimated: Bool
            let details: [Detail]?
        }
        struct Turn: Decodable, Sendable {
            let ordinal: Int
            let used, cached: Int?
        }
        struct Request: Decodable, Sendable {
            struct Source: Decodable, Sendable {
                let label: String
                let input, cached, uncached: Int?
            }
            let ordinal: Int
            let input, cached, uncached: Int?
            let partial, shared: Bool
            let roles: [Source]
        }
        let used, limit, input, cached: Int?
        let categories: [Category]
        let turns: [Turn]
        let requests: [Request]?
    }

    let path: String
    @Environment(TotStore.self) private var store
    @State private var report: Report?
    @State private var failure: String?

    var body: some View {
        List {
            if let failure {
                Section {
                    Text(failure).foregroundStyle(.secondary)
                    Button("Try again") { Task { await load() } }
                }
            } else if let report {
                if let used = report.used {
                    Section("Context window") {
                        if let limit = report.limit, limit > 0 {
                            ProgressView(value: min(1, Double(used) / Double(limit))) {
                                Text("\(used) of \(limit) tokens").monospacedDigit()
                            }
                        } else {
                            LabeledContent("Used tokens", value: used.formatted())
                        }
                        if let input = report.input, input > 0 {
                            LabeledContent("Input", value: input.formatted())
                            if let cached = report.cached, (0...input).contains(cached) {
                                LabeledContent("Uncached input", value: (input - cached).formatted())
                                LabeledContent("Cache hit", value: (Double(cached) / Double(input)).formatted(.percent.precision(.fractionLength(1))))
                            }
                        }
                    }
                } else {
                    Text("No context usage reported yet.").foregroundStyle(.secondary)
                }
                if let requests = report.requests, !requests.isEmpty {
                    Section("Request input") {
                        ForEach(requests, id: \.ordinal) { request in
                            DisclosureGroup {
                                ForEach(request.roles, id: \.label) { source in
                                    inputRow(source.label, source.input, source.cached, source.uncached)
                                }
                                if request.partial {
                                    Text("Partial usage. Some provider counts are unavailable.")
                                        .font(.footnote).foregroundStyle(.secondary)
                                }
                                if request.shared {
                                    Text("Shared work is counted once, on the earliest request.")
                                        .font(.footnote).foregroundStyle(.secondary)
                                }
                            } label: {
                                inputRow("Turn \(request.ordinal)", request.input, request.cached, request.uncached)
                            }
                        }
                    }
                }
                if !report.categories.isEmpty {
                    Section("Used context") {
                        ForEach(report.categories, id: \.label) { category in
                            let label = LabeledContent(category.label, value: (category.estimated ? "≈ " : "") + category.tokens.formatted())
                            if let details = category.details, !details.isEmpty {
                                DisclosureGroup {
                                    ForEach(details.indices, id: \.self) { index in
                                        let detail = details[index]
                                        LabeledContent(detail.count > 1 ? "\(detail.label) × \(detail.count)" : detail.label,
                                                       value: detail.tokens.formatted()).font(.footnote)
                                    }
                                } label: { label }
                            } else {
                                label
                            }
                        }
                    }
                }
                if !report.turns.isEmpty {
                    Section("Recent turns") {
                        ForEach(report.turns.suffix(20).reversed(), id: \.ordinal) { turn in
                            LabeledContent("Turn \(turn.ordinal)") {
                                VStack(alignment: .trailing) {
                                    if let used = turn.used { Text("\(used) tokens") }
                                    if let cached = turn.cached { Text("\(cached) cached").font(.caption) }
                                }.monospacedDigit()
                            }
                        }
                    }
                }
            } else {
                ProgressView("Loading context…")
            }
        }
        .phoneListSurface()
        .navigationTitle("Context").inlineNavigationTitle()
        .task(id: path) { await load() }
        .refreshable { await load() }
    }

    private func inputRow(_ title: String, _ input: Int?, _ cached: Int?, _ uncached: Int?) -> some View {
        LabeledContent(title) {
            VStack(alignment: .trailing) {
                Text(input?.formatted() ?? "—")
                Text("\(cached?.formatted() ?? "—") cached · \(uncached?.formatted() ?? "—") uncached")
                    .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.trailing)
            }.monospacedDigit()
        }
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        guard let api = store.api else { failure = "Reconnect to Tot to view context."; return }
        do {
            let next: Report = try await api.get(path)
            guard !Task.isCancelled, store.api === api else { return }
            report = next
            failure = nil
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }
}
