import SwiftUI

struct TaskDetailView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.openURL) private var openURL
    let taskID: String

    @State private var attempt = 0
    @State private var saved: TaskSummary?
    @State private var failure: String?
    private struct Page: Decodable, Sendable { let items: [TaskSummary] }
    private var task: TaskSummary? { store.tasks.first { $0.id == taskID } ?? saved }

    var body: some View {
        Group {
            if let task { content(task) }
            else if let failure {
                ContentUnavailableView { Label("Task unavailable", systemImage: "checklist") }
                    description: { Text(failure) } actions: { Button("Try again") { attempt += 1 } }
            }
            else { ProgressView("Loading task…") }
        }
        .task(id: "\(taskID)-\(attempt)") {
            failure = nil
            guard let api = store.api else { failure = "Reconnect to read this task."; return }
            var path = URLComponents()
            path.path = "/api/tasks"; path.queryItems = [URLQueryItem(name: "taskId", value: taskID)]
            do {
                let page: Page = try await api.get(path.string!)
                saved = page.items.first { $0.id == taskID || $0.workIds.contains(taskID) }
                if saved == nil { failure = "This task is no longer available." }
            } catch { failure = error.localizedDescription }
        }
        .preference(key: FullHeightDetail.self, value: true)
        .navigationTitle("Task").inlineNavigationTitle()
    }

    private func content(_ task: TaskSummary) -> some View {
        List {
            Section {
                Text(task.title).font(.tot(.headline)).textSelection(.enabled)
                LabeledContent("Status", value: task.label)
                if let project = task.project { LabeledContent("Project", value: project) }
                if let when = task.updatedAt.flatMap(NativeTimestampParser.parse) {
                    LabeledContent("Updated") { Text(when, format: .relative(presentation: .named)) }
                }
            }.listRowBackground(theme.card)
            if let reason = task.reason { detail("Why", reason) }
            if let next = task.next { detail("Next", next) }
            if let progress = task.progress { detail("Progress", progress) }
            if let activity = task.activity { detail("Activity", activity) }
            if let result = saved?.result ?? task.result { detail("Result", result) }
            Section {
                NavigationLink { HostPanelView(panel: .review, taskID: task.id) } label: {
                    Label("Review & follow-through", systemImage: "checklist")
                }
            }.listRowBackground(theme.card)
            if !task.remaining.isEmpty {
                Section("Still to do") {
                    ForEach(task.remaining) { step in
                        VStack(alignment: .leading) {
                            Text(step.title)
                            Text(step.gate).font(.tot(.caption)).foregroundStyle(.secondary)
                        }.accessibilityElement(children: .combine)
                    }
                }.listRowBackground(theme.card)
            }
            if !task.workers.isEmpty {
                Section("Worker threads") {
                    ForEach(task.workers) { worker in
                        NavigationLink(value: worker.reference) {
                            VStack(alignment: .leading) {
                                Text(worker.title)
                                Text([worker.model, worker.status].compactMap { $0 }.formatted(.list(type: .and, width: .narrow)))
                                    .font(.tot(.caption)).foregroundStyle(.secondary)
                            }.accessibilityElement(children: .combine)
                        }
                    }
                }.listRowBackground(theme.card)
            }
            if !task.pullRequests.isEmpty {
                Section("Pull requests") {
                    ForEach(task.pullRequests) { pull in
                        Button { open(pull.url) } label: {
                            VStack(alignment: .leading) {
                                Text(pull.title ?? "\(pull.repository) #\(pull.number)")
                                Text(pullDetail(pull)).font(.tot(.caption)).foregroundStyle(.secondary)
                            }.accessibilityElement(children: .combine)
                        }
                    }
                }.listRowBackground(theme.card)
            }
            if !task.shipments.isEmpty {
                Section("Shipped") {
                    ForEach(task.shipments) { shipment in
                        Button { if let url = shipment.commitUrl { open(url) } } label: {
                            Label(shipment.version ?? "Delivered", systemImage: "shippingbox")
                        }.disabled(shipment.commitUrl == nil)
                    }
                }.listRowBackground(theme.card)
            }
        }.phoneListSurface()
        .refreshable { do { try await store.refresh() } catch { store.error = error.localizedDescription } }
    }

    private func detail(_ title: LocalizedStringKey, _ text: String) -> some View {
        Section(title) { Text(text).textSelection(.enabled) }.listRowBackground(theme.card)
    }

    private func pullDetail(_ pull: TaskSummary.PullRequest) -> String {
        var parts = ["\(pull.repository) #\(pull.number)"]
        if pull.isDraft == true { parts.append("Draft") } else if let state = pull.state { parts.append(state) }
        if let checks = pull.checks, checks.total > 0 {
            parts.append("\(checks.passed) of \(checks.total) checks passed")
        }
        return parts.formatted(.list(type: .and, width: .narrow))
    }

    private func open(_ address: String) {
        guard let url = URL(string: address), url.scheme?.lowercased() == "https" else {
            store.error = "This link is not a secure web address."
            return
        }
        openURL(url)
    }
}
