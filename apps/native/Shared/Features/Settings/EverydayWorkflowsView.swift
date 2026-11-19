import SwiftUI

struct EverydayWorkflowsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var catalog: Catalog?
    @State private var loading = false
    @State private var error: String?
    private struct Workflow: Decodable, Identifiable, Sendable { let id, title, requires, description, prompt: String }
    private struct Connection: Decodable, Identifiable, Sendable { let id: String; let name: String?; let state: String }
    private struct Catalog: Decodable, Sendable {
        let workflows: [Workflow]
        let connections: [Connection]
        let connectionNotice: String
    }
    var body: some View {
        List {
            if let error { Text(error).foregroundStyle(theme.destructive).listRowBackground(theme.card) }
            if let catalog {
                Section("Everyday workflows") {
                    ForEach(catalog.workflows) { workflow in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(workflow.title).font(.tot(.headline))
                            Text(workflow.description).font(.tot(.subheadline)).foregroundStyle(.secondary)
                            Text("Uses: \(workflow.requires)").font(.tot(.caption)).foregroundStyle(.secondary)
                            Button(store.composerText.isEmpty ? "Prepare request" : "Add to draft") { prepare(workflow.prompt) }.disabled(store.draft.pending != nil)
                        }.padding(.vertical, 4)
                    }
                }.listRowBackground(theme.card)
                Section("Apps & connections") {
                    Text(catalog.connectionNotice).font(.tot(.footnote)).foregroundStyle(.secondary)
                    ForEach(catalog.connections) { connection in
                        LabeledContent(connection.name ?? connection.id, value: connection.state.capitalized)
                    }
                    if catalog.connections.isEmpty { Text("No installed apps reported by the selected provider.").foregroundStyle(.secondary) }
                    NavigationLink { HostPanelView(panel: .apps) } label: { Label("Manage apps & connections", systemImage: "square.grid.2x2") }
                }.listRowBackground(theme.card)
            }
        }.phoneListSurface().navigationTitle("Workflows")
            .overlay { if loading && catalog == nil && error == nil { SettingsLoading(label: "Loading workflows") } }
            .task { await reload() }.refreshable { await reload() }
    }

    private func prepare(_ prompt: String) {
        do { try store.insertPanelDraft(prompt); dismiss() } catch { self.error = error.localizedDescription }
    }
    private func reload() async {
        guard let api = store.api else { return }
        loading = true; defer { loading = false }
        do {
            if catalog == nil { catalog = await api.cachedSetting("/api/workflows") }
            catalog = try await api.setting("/api/workflows")
            error = nil
        } catch { self.error = error.localizedDescription }
    }
}
