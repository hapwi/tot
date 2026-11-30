import SwiftUI

struct PersonaActivityRows: View {
    @Environment(TotStore.self) private var store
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
        Group {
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
                } header: { Text(persona.name) }
            }
            ForEach(activity.teams) { team in
                Section(team.title) {
                    ForEach(team.assignments) { assignment in
                        DisclosureGroup {
                            ForEach(assignment.files, id: \.path) { file in Text(file.path).font(.caption) }
                            if let threadId = assignment.threadId {
                                NavigationLink("Open worker thread", value: WorkerReference(threadId: threadId, environmentId: environment, title: assignment.title, status: assignment.status))
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(assignment.title).font(.tot(.subheadline, weight: .medium))
                                let provider = assignment.provider.map { $0 == "claudeAgent" ? "Claude" : $0 == "codex" ? "Codex" : $0 }
                                Text([provider, assignment.statusLabel].compactMap { $0 }.joined(separator: " · "))
                                    .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                            }
                        }
                        .listRowBackground(rowSurface)
                    }
                }
            }
            if !children.isEmpty || !retained.isEmpty {
                Section {
                    ForEach(children) { child in
                        NavigationLink(value: child.reference) {
                            threadLabel(child.title, status: child.attention == "approval" ? "Approval needed"
                                        : child.attention == "question" ? "Needs your response" : child.status.capitalized, detail: [child.model, child.reasoning?.effort].compactMap { $0 }.joined(separator: " · "))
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
        .task(id: references.map(\.id)) {
            guard let api = store.api, let instance = store.connection?.instanceId else { return }
            for reference in references.prefix(4) { WorkerThreadCache.warm(reference, instance: instance, api: api) }
        }
    }

    private var rowSurface: some View {
        theme.card.overlay(theme.foreground.opacity(0.055))
    }

    private func threadLabel(_ title: String, status: String, detail: String = "", bot: Bool = false) -> some View {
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
                    Text(detail.isEmpty ? status : "\(status) · \(detail)").font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                }
            }
        }
        .padding(.vertical, 2)
    }
}
