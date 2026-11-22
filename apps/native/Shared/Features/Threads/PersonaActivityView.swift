import SwiftUI

struct PersonaActivityView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let persona: PersonaActivity
    let environment: String

    var body: some View {
        let current = store.personaActivity.first { $0.id == persona.id }
        let children = current?.children(in: store.agents, environment: environment) ?? []
        let liveIDs = Set(children.map(\.threadId))
        let retained = (current ?? persona).workers.filter { !liveIDs.contains($0.id) }
        let threads = current?.threads ?? persona.threads
        List {
            if !threads.isEmpty {
                Section {
                    ForEach(threads) { thread in
                        let title = thread.title ?? persona.name
                        let status = thread.needsInput ? "waiting" : thread.isWorking ? "running" : "completed"
                        NavigationLink(value: WorkerReference(threadId: thread.id, environmentId: environment, title: title, status: status)) {
                            threadLabel(title, status: current == nil ? "Open conversation" : threadStatus(thread))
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
    }

    private func threadLabel(_ title: String, status: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.tot(.subheadline, weight: .medium))
            Text(status).font(.tot(.caption)).foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
    }

    private func threadStatus(_ thread: PersonaActivity.Thread) -> String {
        if thread.attention == "approval" { return "Approval needed" }
        if thread.attention == "question" { return "Needs your response" }
        return thread.isWorking ? "Working" : "Idle"
    }
}
