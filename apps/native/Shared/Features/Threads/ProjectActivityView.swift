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
                            VStack(alignment: .leading, spacing: 4) {
                                Text(thread.id == bot.mainProjectThreadId ? "Project bot" : thread.title ?? bot.name)
                                    .font(.tot(.subheadline, weight: .medium))
                                Text(thread.statusLabel).font(.tot(.caption)).foregroundStyle(.secondary)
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
                        VStack(alignment: .leading, spacing: 5) {
                            Text(agent.title).font(.tot(.headline))
                            Text([agent.driverKind, agent.model, agent.reasoning?.effort].compactMap { $0 }.joined(separator: " · "))
                                .font(.tot(.caption)).foregroundStyle(.secondary)
                        }.padding(.vertical, 4)
                    }
                    if current != nil {
                        LabeledContent("Status", value: agent.activityStatusLabel)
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
                            VStack(alignment: .leading, spacing: 4) {
                                Text(worker.title).font(.tot(.headline))
                                Text(worker.status.capitalized).font(.tot(.caption)).foregroundStyle(.secondary)
                            }.padding(.vertical, 4)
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
