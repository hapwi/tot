import SwiftUI

struct ProjectActivityView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let group: ProjectActivity
    @State private var action: Agent?

    private var current: ProjectActivity? { store.projectActivity.first { $0.id == group.id } }
    private var botReference: WorkerReference? {
        guard let bot = store.projectBot(for: group), let thread = bot.mainProjectThread,
              let environment = store.personaEnvironment else { return nil }
        return thread.reference(title: thread.title ?? bot.name, environment: environment)
    }

    var body: some View {
        List {
            if let reference = botReference, let thread = store.projectBot(for: group)?.mainProjectThread {
                Section {
                    NavigationLink(value: reference) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Project bot").font(.tot(.subheadline, weight: .medium))
                            Text(thread.statusLabel).font(.tot(.caption)).foregroundStyle(.secondary)
                        }.padding(.vertical, 4)
                    }
                }.listRowBackground(theme.card)
            }
            if current == nil {
                Text("This work is no longer in the activity dock. Its conversation is retained.").foregroundStyle(.secondary)
            }
            ForEach(current?.agents ?? group.agents) { agent in
                Section {
                    NavigationLink(value: agent.reference) {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(agent.title).font(.tot(.headline))
                            Text([agent.driverKind, agent.model].compactMap { $0 }.joined(separator: " · "))
                                .font(.tot(.caption)).foregroundStyle(.secondary)
                        }.padding(.vertical, 4)
                    }
                    if current != nil {
                        LabeledContent("Status", value: agent.attention == "question" ? "Needs your answer" : agent.status)
                        Button(agent.resumable == true ? "Resume work" : "Pause work",
                               systemImage: agent.resumable == true ? "play" : "pause") { action = agent }
                            .disabled(!store.canControl(agent))
                    }
                }.listRowBackground(theme.card)
            }
        }.phoneListSurface()
        // Listed threads are the likely next open; read their recent window ahead of the tap.
        .task(id: botReference?.id) {
            guard let api = store.api, let instance = store.connection?.instanceId else { return }
            if let botReference { WorkerThreadCache.warm(botReference, instance: instance, api: api) }
            for agent in (current?.agents ?? group.agents).prefix(4) { WorkerThreadCache.warm(agent.reference, instance: instance, api: api) }
        }
        .navigationTitle(group.project ?? "Project activity").inlineNavigationTitle()
        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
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
