import SwiftUI
import UniformTypeIdentifiers

struct ProjectKnowledgeView: View {
    private struct Knowledge: Decodable, Sendable {
        struct Document: Identifiable, Decodable, Sendable {
            let id, name, text: String
        }
        let revision: Int
        let instructions: String
        let documents: [Document]
    }

    let hostID: String
    let projectID: String
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var knowledge: Knowledge?
    @State private var draft = ""
    @State private var importing = false
    @State private var removing: Knowledge.Document?
    @State private var busy = false
    @State private var failure: String?
    private var edited: Bool { knowledge.map { $0.instructions != draft } ?? false }

    var body: some View {
        NavigationStack {
            Form {
                if let failure {
                    Section {
                        Text(failure).foregroundStyle(.secondary)
                        if knowledge == nil { Button("Retry") { Task { await request() } } }
                    }
                }
                if let knowledge {
                    Section("Instructions") {
                        TextEditor(text: $draft).frame(minHeight: 146)
                            .accessibilityLabel("Project instructions")
                        if edited {
                            Button("Save instructions") { Task { await request(["kind": "instructions", "text": draft]) } }
                                .disabled(draft.utf8.count > 8192)
                            Button("Discard edits", role: .cancel) { draft = knowledge.instructions }
                        }
                    }
                    Section {
                        ForEach(knowledge.documents) { document in
                            NavigationLink {
                                ScrollView {
                                    Text(document.text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding()
                                }.navigationTitle(document.name).inlineNavigationTitle()
                            } label: { Label(document.name, systemImage: "doc.text") }
                            .swipeActions {
                                Button("Remove", role: .destructive) { removing = document }
                                    .disabled(edited)
                            }
                        }
                        Button("Add document", systemImage: "plus") { importing = true }
                            .disabled(edited || knowledge.documents.count >= 12)
                    } header: { Text("Documents") } footer: {
                        Text("Up to 12 text documents, 24 KiB total.")
                    }
                } else if failure == nil {
                    ProgressView("Loading knowledge…")
                }
            }
            .phoneListSurface()
            .disabled(busy)
            .navigationTitle("Project knowledge").inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.disabled(edited || busy)
                }
            }
            .confirmationDialog("Remove \(removing?.name ?? "document")?", isPresented: Binding(
                get: { removing != nil }, set: { if !$0 { removing = nil } }
            ), presenting: removing) { document in
                Button("Remove", role: .destructive) { Task { await request(["kind": "remove", "id": document.id]) } }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.text, .json]) { result in
                do {
                    let url = try result.get()
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    let handle = try FileHandle(forReadingFrom: url)
                    defer { try? handle.close() }
                    guard let data = try handle.read(upToCount: 24_577), data.count <= 24_576,
                          let text = String(data: data, encoding: .utf8) else {
                        throw TotError.message("Choose a UTF-8 text file up to 24 KiB.")
                    }
                    Task { await request(["kind": "add", "name": url.lastPathComponent, "text": text]) }
                } catch { failure = error.localizedDescription }
            }
            .task(id: projectID) { await request() }
        }
        .interactiveDismissDisabled(edited || busy)
    }

    private func request(_ change: [String: Any]? = nil) async {
        guard !busy else { return }
        guard let api = store.api, api.record.instanceId == hostID, api.record.fullControl else {
            failure = "Reconnect to this host with full control."
            return
        }
        busy = true
        defer { busy = false }
        var body: [String: Any] = ["projectId": projectID]
        if var change, let knowledge {
            change["revision"] = knowledge.revision
            body["change"] = change
        }
        do {
            let result: Knowledge = try await api.postResult("/api/projects/context", body)
            guard store.api === api, !Task.isCancelled else { return }
            knowledge = result
            draft = result.instructions
            failure = nil
        } catch { failure = error.localizedDescription }
    }
}
