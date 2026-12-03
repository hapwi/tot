import SwiftUI

/// Workers in this Tot host’s own environment.
struct ThreadsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store

    var inFlightOnly = false

    private var workers: [Agent] {
        inFlightOnly ? store.localWorkers.filter { $0.isExecuting || $0.attention == "approval" || $0.attention == "question" } : store.localWorkers
    }

    var body: some View {
        List {
            if let error = store.localWorkerError { Text(error).foregroundStyle(theme.destructive).listRowBackground(theme.card) }
            if inFlightOnly, let environment = store.personaEnvironment {
                ForEach(store.personaActivity) { persona in
                    ForEach(persona.visibleThreads.filter { $0.isWorking || $0.needsInput || $0.waitingForWorkers == true }) { thread in
                        NavigationLink(value: thread.reference(title: persona.name, environment: environment)) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(persona.name).font(.tot(.body, weight: .medium))
                                Text(thread.statusLabel).font(.tot(.footnote)).foregroundStyle(.secondary)
                            }
                        }
                        .listRowBackground(theme.card)
                    }
                }
            }
            ForEach(workers) { agent in
                NavigationLink(value: agent.reference) { row(agent) }
            }.listRowBackground(theme.card)
        }.phoneListSurface()
        .overlay {
            if workers.isEmpty && (!inFlightOnly || store.personaActivity.isEmpty) && store.localWorkerError == nil {
                ContentUnavailableView(inFlightOnly ? "No work in flight" : "No active workers", systemImage: "person.2")
            }
        }
        .preference(key: FullHeightDetail.self, value: true)
        .navigationTitle(inFlightOnly ? "In flight" : "Workers")
        .task { await refresh() }
        .refreshable { await refresh() }
        .toolbar {
            PhoneToolbarActions {
                Button { Task { await refresh() } } label: {
                    PhoneToolbarSymbol(title: "Refresh", name: "arrow.clockwise")
                }
            }
        }
    }

    private func row(_ agent: Agent) -> some View {
        let metadata = [agent.activityStatusLabel, agent.projectTitle, agent.model].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }.joined(separator: " · ")
        return HStack(spacing: 12) {
            ProviderMark(driver: agent.driverKind, size: 22)
                .frame(width: 28, height: 28)
            VStack(alignment: .leading, spacing: 4) {
                Text(agent.title).font(.tot(.body, weight: .medium)).lineLimit(2)
                Text(metadata).font(.tot(.footnote)).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private func refresh() async {
        do { try await store.refresh() }
        catch { store.error = error.localizedDescription }
    }
}
