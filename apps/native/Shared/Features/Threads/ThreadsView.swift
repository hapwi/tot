import SwiftUI

/// Project worker threads that Tot has started or that exist in the connected T3 projects.
/// They are inspected read-only; Tot's own conversation stays in Chat.
struct ThreadsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store

    var body: some View {
        List {
            if let error = store.agentErrors { Text(error).foregroundStyle(theme.destructive).listRowBackground(theme.card) }
            ForEach(store.agents) { agent in
                NavigationLink(value: agent.reference) { row(agent) }
            }.listRowBackground(theme.card)
        }.phoneListSurface()
        .overlay { if store.agents.isEmpty && store.agentErrors == nil { ContentUnavailableView("No project workers", systemImage: "person.2") } }
        .preference(key: FullHeightDetail.self, value: true)
        .navigationTitle("Workers")
        .navigationDestination(for: WorkerReference.self) { worker in WorkerThreadView(worker: worker) }
        .task { await refresh() }
        .refreshable { await refresh() }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Refresh", systemImage: "arrow.clockwise") { Task { await refresh() } }
            }
        }
    }

    private func row(_ agent: Agent) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Group {
                if agent.isExecuting { ProgressView().controlSize(.small) }
                else if agent.attention == "question" {
                    Image(systemName: "questionmark.bubble.fill").foregroundStyle(.tint)
                        .accessibilityLabel("Waiting for an answer")
                } else { Image(systemName: "circle.fill").font(.system(size: 7)).foregroundStyle(.tertiary) }
            }
            .frame(width: 20)
            if let driver = agent.driverKind { ProviderMark(driver: driver) }
            VStack(alignment: .leading, spacing: 3) {
                Text(agent.title).font(.tot(.body, weight: .medium)).lineLimit(2)
                HStack(spacing: 4) {
                    Text(agent.status).foregroundStyle(agent.isExecuting ? store.tintColor : Color.secondary)
                    if let project = agent.projectTitle { Text("·"); Text(project).lineLimit(1) }
                    if let model = agent.model { Text("·"); Text(model).lineLimit(1) }
                }
                .font(.tot(.footnote)).foregroundStyle(.secondary)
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
