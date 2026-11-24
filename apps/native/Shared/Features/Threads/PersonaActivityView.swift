import SwiftUI

struct PersonaActivityView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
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
                            threadLabel(title, status: current == nil ? "Open conversation" : thread.statusLabel)
                        }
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
                    }
                    ForEach(retained) { worker in
                        NavigationLink(value: WorkerReference(threadId: worker.id, environmentId: environment, title: worker.title, status: worker.status)) {
                            threadLabel(worker.title, status: worker.status == "completed" ? "Finished" : worker.status.capitalized)
                        }
                    }
                } header: { Text("Workers") }
            }
        }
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

    private func threadLabel(_ title: String, status: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.tot(.subheadline, weight: .medium))
            Text(status).font(.tot(.caption)).foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
    }
}
