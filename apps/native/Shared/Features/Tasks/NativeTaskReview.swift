import SwiftUI

struct NativeTaskReview: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    let taskID: String
    @State private var reports: [Report] = []
    @State private var events: EventSettings?
    @State private var policy: Policy?
    @State private var busy = false
    @State private var error: String?

    private struct Report: Decodable, Identifiable, Sendable {
        let id, threadId, environmentId, summary, freshness: String
        let heads: [String: String]
        let changedFiles, decisions, risks, unfinished: [String]
        let checks: [Check]
        let proofs: [Proof]
        struct Check: Decodable, Sendable { let command, result: String; let note: String?; let verified: Bool }
        struct Proof: Decodable, Sendable { let messageId: String; let names: [String] }
    }
    private struct Policy: Decodable, Equatable, Sendable {
        var responses: [String: String]
        var maxReactionsPerDay: Int
    }
    private struct EventSettings: Decodable, Sendable {
        let policy: Policy
        let observations: [Observation]
        struct Observation: Decodable, Sendable { let reason, observedAt: String }
    }
    private let kinds = [("checks", "CI results"), ("review", "Review feedback"), ("conflict", "Merge conflicts"), ("state", "PR status")]
    private var editable: Bool { !busy && store.connection?.scopes.contains("settings:write") == true }

    var body: some View {
        List {
            ForEach(reports) { report in
                Section("Review result") {
                    Text(report.summary).textSelection(.enabled)
                    Text(freshness(report)).font(.footnote).foregroundStyle(.secondary)
                    ForEach(report.heads.keys.sorted(), id: \.self) { key in
                        LabeledContent(key, value: String(report.heads[key]?.prefix(8) ?? ""))
                    }
                    if let worker = store.tasks.first(where: { $0.id == taskID })?.workers.first(where: { $0.threadId == report.threadId && ($0.environmentId == nil || $0.environmentId == report.environmentId) }) {
                        NavigationLink { WorkerThreadView(worker: worker.reference) } label: { Text(worker.title) }
                    }
                    details("Files changed", report.changedFiles)
                    if !report.checks.isEmpty {
                        DisclosureGroup("Checks") {
                            ForEach(Array(report.checks.enumerated()), id: \.offset) { _, check in
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(check.command).font(.footnote.monospaced()).textSelection(.enabled)
                                    Text(check.result == "not-run" ? "Not run" : (check.verified ? check.result.capitalized : "Reported " + check.result))
                                    if let note = check.note { Text(note).foregroundStyle(.secondary) }
                                }
                            }
                        }
                    }
                    details("Approach and decisions", report.decisions)
                    details("Risks", report.risks)
                    details("Unfinished", report.unfinished)
                    ForEach(report.proofs, id: \.messageId) { proof in
                        Button(proof.names.isEmpty ? "Show proof" : proof.names.joined(separator: ", ")) {
                            Task { do { try await store.showProof(proof.messageId) } catch { self.error = error.localizedDescription } }
                        }
                    }
                }.listRowBackground(theme.card)
            }
            if policy != nil {
                Section("Follow-through") {
                    ForEach(kinds, id: \.0) { kind in
                        Picker(kind.1, selection: Binding(get: { policy?.responses[kind.0] ?? "react" }, set: { policy?.responses[kind.0] = $0 })) {
                            Text("React").tag("react"); Text("Keep as context").tag("context"); Text("Ignore").tag("ignore")
                        }
                    }
                    Stepper("Daily reaction limit: \(policy?.maxReactionsPerDay ?? 0)", value: Binding(get: { policy?.maxReactionsPerDay ?? 1 }, set: { policy?.maxReactionsPerDay = $0 }), in: 1...50)
                    Button("Save follow-through settings") { Task { await save() } }.disabled(events?.policy == policy)
                }.disabled(!editable).listRowBackground(theme.card)
            }
            if let observations = events?.observations, !observations.isEmpty {
                Section("Recent events") {
                    ForEach(Array(observations.prefix(5).enumerated()), id: \.offset) { _, event in
                        VStack(alignment: .leading) {
                            Text(event.reason)
                            if let date = NativeTimestampParser.parse(event.observedAt) { Text(date, style: .relative).font(.footnote).foregroundStyle(.secondary) }
                        }
                    }
                }.listRowBackground(theme.card)
            }
            if let error {
                Section { Text(error).foregroundStyle(theme.destructive); Button("Try again") { Task { await load() } } }.listRowBackground(theme.card)
            }
        }.phoneListSurface()
        .overlay { if busy && events == nil && reports.isEmpty { ProgressView().accessibilityLabel("Loading review") } }
        .task(id: taskID) { await load() }
    }

    private func freshness(_ report: Report) -> String {
        let changed = store.tasks.first { $0.id == taskID }?.pullRequests.contains { pr in
            guard let head = pr.headCommit, let saved = report.heads[pr.id] else { return false }
            return head != saved
        } ?? false
        if changed || report.freshness == "stale" { return "The pull request changed after this report." }
        return report.freshness == "current" ? "The last observed commit matches this report." : "This report has no verified current commit."
    }

    @ViewBuilder private func details(_ title: String, _ values: [String]) -> some View {
        if !values.isEmpty {
            DisclosureGroup(title) {
                ForEach(Array(values.enumerated()), id: \.offset) { _, value in Text(value).textSelection(.enabled) }
            }
        }
    }

    private func path(_ route: String) -> String {
        var url = URLComponents()
        url.path = "/api/tasks/" + route
        url.queryItems = [URLQueryItem(name: "taskId", value: taskID)]
        return url.string!
    }

    private func load() async {
        guard let api = store.api, !busy else { return }
        busy = true; error = nil; defer { busy = false }
        do {
            async let review: [Report] = api.get(path("review"))
            async let configuration: EventSettings = api.get(path("events"))
            let (evidence, settings) = try await (review, configuration)
            try Task.checkCancellation()
            reports = evidence; events = settings; policy = settings.policy
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }

    private func save() async {
        guard editable, let api = store.api, let policy else { return }
        error = nil; busy = true; defer { busy = false }
        do {
            let saved: EventSettings = try await api.postResult("/api/tasks/events", ["taskId": taskID, "policy": ["responses": policy.responses, "maxReactionsPerDay": policy.maxReactionsPerDay]])
            events = saved; self.policy = saved.policy
        } catch { self.error = error.localizedDescription }
    }
}
