import SwiftUI

struct ProjectActivityView: View {
    @Environment(\.dismiss) private var dismiss
    let group: ProjectActivity
    @State private var action: Agent?

    var body: some View {
        List { ProjectActivityRows(group: group, action: $action) }
            .phoneListSurface()
        .navigationTitle(group.project ?? "Project activity").inlineNavigationTitle()
        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
        .workerActionDialog(action: $action)
    }
}

struct ProjectActivityRows: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let group: ProjectActivity
    @Binding var action: Agent?
    private var current: ProjectActivity? { store.projectActivity.first { $0.id == group.id } }
    var body: some View {
        let shown = current ?? group
        let agents = shown.agents
        let bot = store.projectBot(for: group) ?? shown.bot
        let threads = bot?.visibleThreads ?? []
        let knownThreads = Set(threads.map(\.id) + agents.map(\.threadId))
        let retainedWorkers = bot?.workers.filter { !knownThreads.contains($0.id) } ?? []
        let botReferences = group.environmentId.map { environment in
            threads.map { $0.reference(title: $0.title ?? bot?.name ?? "Project bot", environment: environment) }
        } ?? []
        let references = botReferences + agents.map(\.reference)
        Group {
            if let bot, let environment = group.environmentId, !threads.isEmpty {
                Section {
                    ForEach(threads) { thread in
                        NavigationLink(value: thread.reference(title: thread.title ?? bot.name, environment: environment)) {
                            HStack(spacing: 12) {
                                ProjectIconView(projectId: shown.projectId, size: 26, name: shown.project ?? bot.name)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(thread.id == bot.mainProjectThreadId ? bot.name : thread.title ?? bot.name)
                                        .font(.tot(.body, weight: .medium)).lineLimit(2)
                                    Text(thread.id == bot.mainProjectThreadId ? "Project bot · \(thread.statusLabel)" : thread.statusLabel)
                                        .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                                }
                            }.padding(.vertical, 4)
                        }
                    }
                }.listRowBackground(theme.card)
            }
            if current == nil {
                Text("This work is no longer in the activity dock. Its conversation is retained.").foregroundStyle(.secondary)
            }
            ForEach(agents) { agent in
                Section {
                    NavigationLink(value: agent.reference) {
                        ProjectWorkerRow(agent)
                    }
                    if current != nil {
                        Button(agent.resumable == true ? "Resume work" : "Pause work",
                               systemImage: agent.resumable == true ? "play" : "pause") { action = agent }
                            .disabled(!store.canControl(agent))
                    }
                }.listRowBackground(theme.card)
            }
            if let environment = group.environmentId, !retainedWorkers.isEmpty {
                Section("Workers") {
                    ForEach(retainedWorkers) { worker in
                        NavigationLink(value: WorkerReference(threadId: worker.id, environmentId: environment, title: worker.title, status: worker.status)) {
                            ProjectWorkerRow(worker)
                        }
                    }
                }.listRowBackground(theme.card)
            }
        }
        // Listed threads are the likely next open; read their recent window ahead of the tap.
        .task(id: references.map(\.id)) {
            guard let api = store.api, let instance = store.connection?.instanceId else { return }
            for reference in references.prefix(5) { WorkerThreadCache.warm(reference, instance: instance, api: api) }
        }
    }
}

/// Shared by the project activity sheet, Team, and In flight.
struct ProjectWorkerRow: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let title, status: String
    let driver, model, reasoning: String?
    let running: Bool
    let started, ended: Date?

    init(_ agent: Agent) {
        title = agent.title
        status = agent.activityStatusLabel
        driver = agent.driverKind
        model = agent.model
        reasoning = agent.reasoning.flatMap { $0.effort == nil ? nil : $0.label }
        running = agent.isExecuting && agent.attention == nil
        started = Self.date(agent.startedAt)
        ended = nil
    }

    init(_ worker: PersonaActivity.Worker) {
        title = worker.title
        status = worker.statusLabel
        driver = worker.driverKind
        model = worker.model
        reasoning = worker.reasoningLabel
        running = ["preparing", "starting", "running", "in_progress"].contains(worker.status)
            && worker.attention == nil && worker.paused != true
        started = worker.timing.map { Date(timeIntervalSince1970: $0.startMs / 1000) } ?? Self.date(worker.startedAt)
        ended = worker.timing?.endMs.map { Date(timeIntervalSince1970: $0 / 1000) }
    }

    private static func date(_ value: String?) -> Date? {
        guard let value else { return nil }
        return (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value))
            ?? (try? Date.ISO8601FormatStyle().parse(value))
    }

    private var modelName: String? {
        guard let model else { return nil }
        return store.composerProviders.lazy
            .filter { driver == nil || $0.driverKind == driver || $0.id == driver }
            .flatMap(\.models).first { $0.id == model }?.label ?? model
    }

    var body: some View {
        HStack(spacing: 12) {
            ProviderMark(driver: driver, size: 21).frame(width: 26)
            VStack(alignment: .leading, spacing: 5) {
                Text(title).font(.tot(.body, weight: .medium)).lineLimit(2)
                if let model = modelName {
                    Text([model, reasoning].compactMap { $0 }.joined(separator: " · "))
                        .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground).lineLimit(1)
                }
                HStack(spacing: 5) {
                    Circle().fill(running ? Color.green : theme.mutedForeground)
                        .frame(width: 6, height: 6).accessibilityHidden(true)
                    Text(status)
                }.font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
            }
            Spacer(minLength: 4)
            if let started, let ended {
                let seconds = max(0, Int(ended.timeIntervalSince(started)))
                Text(Duration.seconds(seconds).formatted(.time(pattern: seconds >= 3600 ? .hourMinuteSecond : .minuteSecond)))
                    .accessibilityHint("Elapsed time")
                    .font(.tot(.caption)).monospacedDigit().foregroundStyle(theme.mutedForeground)
            } else if running, let started, started <= .now {
                Text(started, style: .timer)
                    .accessibilityHint("Elapsed time")
                    .font(.tot(.caption)).monospacedDigit().foregroundStyle(theme.mutedForeground)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

extension View {
    func workerActionDialog(action: Binding<Agent?>) -> some View {
        modifier(WorkerActionDialog(action: action))
    }
}

private struct WorkerActionDialog: ViewModifier {
    @Environment(TotStore.self) private var store
    @Binding var action: Agent?

    func body(content: Content) -> some View {
        content
        .confirmationDialog(action?.resumable == true ? "Resume this worker?" : "Pause this worker?",
                            isPresented: Binding(get: { action != nil }, set: { if !$0 { action = nil } }), titleVisibility: .visible) {
            if let agent = action {
                Button(agent.resumable == true ? "Resume" : "Pause") {
                    action = nil
                    Task { do { try await store.control(agent) } catch { store.error = error.localizedDescription } }
                }
            }
            Button("Cancel", role: .cancel) { action = nil }
        } message: { Text("Keep this worker’s existing thread and edits. Host permissions still apply.") }
    }
}
