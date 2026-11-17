import SwiftUI

struct EverydayWorkflowsView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var catalog: Catalog?
    @State private var saved: [SavedPrompt] = []
    @State private var loading = false
    @State private var error: String?
    private struct Workflow: Decodable, Identifiable, Sendable { let id, title, requires, description, prompt: String }
    private struct Connection: Decodable, Identifiable, Sendable { let id: String; let name: String?; let state: String }
    private struct Catalog: Decodable, Sendable {
        let workflows: [Workflow]
        let connections: [Connection]
        let connectionNotice: String
    }
    private struct SavedPrompt: Decodable, Identifiable, Sendable { let id: String; let prompt: String }
    private struct Stash: Decodable, Sendable { let entries: [SavedPrompt]? }

    var body: some View {
        List {
            if loading { ProgressView("Loading workflows…") }
            if let error { Text(error).foregroundStyle(.red) }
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
                }
                Section("Apps & connections") {
                    Text(catalog.connectionNotice).font(.tot(.footnote)).foregroundStyle(.secondary)
                    ForEach(catalog.connections) { connection in
                        LabeledContent(connection.name ?? connection.id, value: connection.state.capitalized)
                    }
                    if catalog.connections.isEmpty { Text("No installed apps reported by the selected provider.").foregroundStyle(.secondary) }
                    Text("Manage apps and provider sign-ins on your Tot host. Requests check actual access before using a service.")
                        .font(.tot(.footnote)).foregroundStyle(.secondary)
                }
            }
            if !saved.isEmpty {
                Section("Saved prompts · shared with your other devices") {
                    ForEach(saved) { entry in
                        Button { prepare(entry.prompt) } label: {
                            Text(entry.prompt).lineLimit(3).foregroundStyle(.primary)
                        }.disabled(store.draft.pending != nil)
                    }
                }
            }
        }.navigationTitle("Workflows & connections")
            .task { await reload() }.refreshable { await reload() }
    }
    private func prepare(_ prompt: String) {
        store.composerText = store.composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? prompt : store.composerText + "\n\n" + prompt
        dismiss()
    }
    private func reload() async {
        guard let api = store.api else { return }
        loading = true; defer { loading = false }
        do {
            catalog = try await api.get("/api/workflows")
            let stash: Stash = try await api.get("/api/prompt-stash")
            saved = stash.entries ?? []; error = nil
        } catch { self.error = error.localizedDescription }
    }
}
