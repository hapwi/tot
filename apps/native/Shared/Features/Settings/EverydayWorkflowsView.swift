import SwiftUI

struct EverydayWorkflowsView: View {
    @Environment(\.conversationTheme) private var theme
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
    private struct SavedPrompt: Identifiable, Sendable {
        let id, prompt: String
        let files: [String]
        let images: [ImagePart]
        let records: Data?
        let reply: ComposerDraft.ReplyReference?
        struct ImagePart: Decodable, Sendable { let name, mimeType, dataUrl: String }
        struct Entry: Decodable { let id, prompt: String; let attachments: [ImagePart]; let files: [FilePart]?; let nativeReply: ComposerDraft.ReplyReference? }
        struct FilePart: Decodable { let id: String }

        @concurrent static func load(_ data: Data) async throws -> [Self] {
            guard let stash = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let entries = stash["entries"] as? [[String: Any]] else { return [] }
            return try entries.map { row in
                let entry = try JSONDecoder().decode(Entry.self, from: JSONSerialization.data(withJSONObject: row))
                let records = row["records"] as? [[String: Any]] ?? []
                return Self(id: entry.id, prompt: entry.prompt, files: entry.files?.map(\.id) ?? [], images: entry.attachments,
                            records: records.isEmpty ? nil : try JSONSerialization.data(withJSONObject: records, options: .sortedKeys),
                            reply: entry.nativeReply)
            }
        }
    }
    @State private var removal: SavedPrompt?
    @State private var saving = false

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
            Section("Saved prompts") {
                if !store.draft.text.isEmpty || !store.draft.photos.isEmpty || store.draft.task != nil || store.draft.contextRecords != nil || store.draft.reply != nil {
                    Button("Save current draft", systemImage: "bookmark") { Task { await saveDraft() } }
                        .disabled(saving || store.uploading || store.connection?.canChat != true)
                }
                ForEach(saved) { entry in
                    Button { Task { await restore(entry) } } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(TaskReference.strip(entry.prompt).isEmpty ? "Saved draft" : TaskReference.strip(entry.prompt)).lineLimit(3).foregroundStyle(.primary)
                            if !entry.images.isEmpty || !entry.files.isEmpty {
                                Text("Attachments: \(entry.images.count + entry.files.count)").font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }.disabled(store.draft.pending != nil || store.connection?.canChat != true || store.uploading || saving)
                    .swipeActions { Button("Delete", role: .destructive) { removal = entry } }
                }
            }.listRowBackground(theme.card)
        }.phoneListSurface().navigationTitle("Workflows")
            .confirmationDialog("Delete this saved prompt from all devices?", item: $removal) { entry in
                Button("Delete prompt", role: .destructive) { Task { await remove(entry) } }
            }
            .task { await reload() }.refreshable { await reload() }
    }
    private func saveDraft() async {
        guard !saving, let api = store.api, store.connection?.canChat == true else { return }
        saving = true; defer { saving = false }
        let draft = store.draft.snapshot
        do {
            var files: [[String: Any]] = [], images: [[String: Any]] = []
            var imageBytes = 0
            for photo in draft.photos {
                if photo.isFile {
                    let data = try await api.postData("/api/prompt-stash/file", ["action": "save", "photoId": photo.id])
                    guard let file = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw TotError.message("The host returned an invalid file.") }
                    files.append(file)
                } else {
                    imageBytes += photo.sizeBytes
                    guard imageBytes < 12 * 1024 * 1024 else { throw TotError.message("The images are too large for a saved prompt.") }
                    let bytes = try await api.media(photo.url)
                    images.append(["id": photo.id, "name": photo.name, "sizeBytes": bytes.count, "mimeType": photo.mimeType,
                                   "dataUrl": "data:\(photo.mimeType);base64," + bytes.base64EncodedString()])
                }
            }
            var entry: [String: Any] = ["id": UUID().uuidString, "createdAt": Date().ISO8601Format(),
                "prompt": TaskReference.attach(draft.text, draft.task, draft.extraTasks ?? []),
                "files": files, "attachments": images, "droppedImageNames": []]
            var records = try draft.contextRecords.flatMap { try JSONSerialization.jsonObject(with: $0) as? [[String: Any]] } ?? []
            if let reply = draft.reply {
                entry["nativeReply"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(reply))
                if let record = store.savedReplyRecord(reply) {
                    records.removeAll { $0["kind"] as? String == "tot-reply" }
                    records.append(record)
                }
            }
            entry["records"] = records
            guard store.api === api else { throw TotError.message("The connected host changed.") }
            try await api.post("/api/prompt-stash", ["put": [entry]])
            await reload()
        } catch { self.error = error.localizedDescription }
    }

    private func restore(_ entry: SavedPrompt) async {
        guard !saving, let api = store.api else { return }
        saving = true; defer { saving = false }
        var photos: [Photo] = []
        do {
            guard store.draft.text.isEmpty, store.draft.photos.isEmpty, store.draft.task == nil, store.draft.reply == nil,
                  store.draft.contextRecords == nil else { throw TotError.message("Clear the current draft before restoring a saved prompt.") }
            guard entry.files.count + entry.images.count <= 100 else { throw TotError.message("This draft has too many attachments.") }
            for image in entry.images {
                let prefix = "data:\(image.mimeType);base64,"
                guard image.dataUrl.hasPrefix(prefix), let data = Data(base64Encoded: String(image.dataUrl.dropFirst(prefix.count))) else {
                    throw TotError.message("A saved image is unreadable.")
                }
                photos.append(try await api.upload(data, name: image.name, mime: image.mimeType))
            }
            for id in entry.files {
                photos.append(try await api.postResult("/api/prompt-stash/file", ["action": "restore", "promptId": entry.id, "fileId": id]))
            }
            guard store.api === api else { throw TotError.message("The connected host changed.") }
            var reply = entry.reply
            if reply == nil, let records = entry.records, let values = try JSONSerialization.jsonObject(with: records) as? [[String: Any]],
               let value = values.first(where: { $0["kind"] as? String == "tot-reply" }), let payload = value["payload"] as? [String: Any],
               let environment = payload["environmentId"] as? String, environment == store.state?.coordinator?.session?.environmentId,
               let thread = payload["threadId"] as? String, thread == store.state?.coordinator?.session?.threadId,
               let source = payload["messageId"] as? String, let quote = payload["quote"] as? String {
                reply = .init(messageId: "tot-chat-message:\(environment):\(source)", excerpt: quote, personaID: payload["personaId"] as? String, sourceID: source)
            }
            try store.restoreDraft(entry.prompt, photos: photos, records: entry.records, reply: reply)
            dismiss()
        } catch {
            self.error = error.localizedDescription
            for photo in photos { try? await api.post("/api/photo/discard", ["id": photo.id]) }
        }
    }

    private func remove(_ entry: SavedPrompt) async {
        guard let api = store.api else { return }
        do { try await api.post("/api/prompt-stash", ["remove": [entry.id]]); await reload() }
        catch { self.error = error.localizedDescription }
    }

    private func prepare(_ prompt: String) {
        do { try store.insertPanelDraft(prompt); dismiss() } catch { self.error = error.localizedDescription }
    }
    private func reload() async {
        guard let api = store.api else { return }
        loading = true; defer { loading = false }
        do {
            catalog = try await api.get("/api/workflows")
            saved = try await SavedPrompt.load(api.getData("/api/prompt-stash")); error = nil
        } catch { self.error = error.localizedDescription }
    }
}
