import SwiftUI

/// Workers in this Tot host’s own environment.
struct ThreadsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store

    var body: some View {
        List {
            if let error = store.localWorkerError { Text(error).foregroundStyle(theme.destructive).listRowBackground(theme.card) }
            ForEach(store.localWorkers) { agent in
                NavigationLink(value: agent.reference) { row(agent) }
            }.listRowBackground(theme.card)
        }.phoneListSurface()
        .overlay { if store.localWorkers.isEmpty && store.localWorkerError == nil { ContentUnavailableView("No project workers", systemImage: "person.2") } }
        .preference(key: FullHeightDetail.self, value: true)
        .navigationTitle("Workers")
        .navigationDestination(for: WorkerReference.self) { worker in WorkerThreadView(worker: worker) }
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
        let status = agent.attention == "question" ? "Needs your answer" : agent.status.capitalized
        let metadata = [status, agent.projectTitle, agent.model].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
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
