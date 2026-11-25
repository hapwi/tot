import SwiftUI

struct PersonaActivityView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.conversationTheme) private var theme
    let persona: PersonaActivity
    let environment: String

    var body: some View {
        let current = store.personaActivity.first { $0.id == persona.id }
        let activity = current ?? persona
        let children = activity.children(in: store.agents, environment: environment)
        let liveIDs = Set(children.map(\.threadId))
        let retained = activity.workers.filter { !liveIDs.contains($0.id) }
        let threads = activity.visibleThreads
        let references = threads.map { $0.reference(title: $0.title ?? persona.name, environment: environment) }
            + children.map(\.reference)
            + retained.map { WorkerReference(threadId: $0.id, environmentId: environment, title: $0.title, status: $0.status) }
        List {
            if !threads.isEmpty {
                Section {
                    ForEach(threads) { thread in
                        let isBot = thread.id == activity.mainProjectThreadId
                        let title = isBot ? "Project bot" : thread.title ?? persona.name
                        NavigationLink(value: thread.reference(title: thread.title ?? persona.name, environment: environment)) {
                            threadLabel(title, status: current == nil ? "Open conversation" : thread.statusLabel, bot: isBot)
                        }
                        .listRowBackground(rowSurface)
                    }
                } header: { Text("Conversations") }
            }
            if !children.isEmpty || !retained.isEmpty {
                Section {
                    ForEach(children) { child in
                        NavigationLink(value: child.reference) {
                            threadLabel(child.title, status: child.attention == "approval" ? "Approval needed"
                                        : child.attention == "question" ? "Needs your response" : child.status.capitalized)
                        }
                        .listRowBackground(rowSurface)
                    }
                    ForEach(retained) { worker in
                        NavigationLink(value: WorkerReference(threadId: worker.id, environmentId: environment, title: worker.title, status: worker.status)) {
                            threadLabel(worker.title, status: worker.status == "completed" ? "Finished" : worker.status.capitalized)
                        }
                        .listRowBackground(rowSurface)
                    }
                } header: { Text("Workers") }
            }
        }
        .listStyle(.insetGrouped)
        .phoneListSurface()
        .navigationTitle(persona.name)
        .inlineNavigationTitle()
        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
        .task(id: references.map(\.id)) {
            guard let api = store.api, let instance = store.connection?.instanceId else { return }
            for reference in references.prefix(4) { WorkerThreadCache.warm(reference, instance: instance, api: api) }
        }
    }

    private var rowSurface: some View {
        theme.card.overlay(theme.foreground.opacity(0.055))
    }

    private func threadLabel(_ title: String, status: String, bot: Bool = false) -> some View {
        let profile = store.personaProfiles[persona.id]
        let active = ["Running", "Working", "Starting"].contains(status)
        let waiting = ["Waiting for workers", "Approval needed", "Needs your response"].contains(status)
        return HStack(spacing: 12) {
            if bot {
                PersonaTile(id: persona.id, icon: profile?.icon, color: profile?.color ?? .slate,
                            updatedAt: profile?.updatedAt ?? "", size: 32)
            } else {
                Image(systemName: "bubble.left")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(theme.mutedForeground)
                    .frame(width: 32, height: 32)
                    .background(theme.foreground.opacity(0.08), in: .rect(cornerRadius: 9))
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.tot(.subheadline, weight: .medium))
                HStack(spacing: 5) {
                    if active || waiting {
                        Circle().fill(waiting ? theme.waiting : theme.settled).frame(width: 5, height: 5)
                            .accessibilityHidden(true)
                    }
                    Text(status).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                }
            }
        }
        .padding(.vertical, 2)
    }
}
