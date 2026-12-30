import SwiftUI

struct RunCheckpoints: View {
    private struct Page: Decodable, Sendable {
        struct Run: Decodable, Sendable, Identifiable {
            let runId, status, capturedAt: String
            let number, changedFiles: Int
            var id: String { runId }
        }
        let runs: [Run]
    }
    private struct Checkpoints: Decodable, Sendable {
        struct Snapshot: Decodable, Sendable { let commit: String; let changedFiles: Int }
        let before, after: Snapshot?
    }
    private struct Recovery: Decodable, Sendable { let path, branch: String; let existing: Bool }

    let host: String
    let thread: String
    @Environment(\.dismiss) private var dismiss
    @Environment(TotStore.self) private var store
    @State private var busy = false
    @State private var failure: String?
    @State private var page: Page?
    @State private var selected: Page.Run?
    @State private var checkpoints: Checkpoints?
    @State private var recovery: Recovery?
    private let endpoint = "/api/agent/checkpoints"

    var body: some View {
        NavigationStack {
            List {
                if let failure { Text(failure).foregroundStyle(.red) }
                if busy { ProgressView().accessibilityLabel("Contacting host") }
                if let recovery {
                    Section(recovery.existing ? "Existing checkout" : "Recovery checkout created") {
                        Text(recovery.path).textSelection(.enabled)
                        Text(recovery.branch).textSelection(.enabled)
                    }
                } else {
                    if let selected {
                        Section("Run \(selected.number) · \(selected.status)") { Text(selected.capturedAt) }
                        choices
                    } else if let page {
                        ForEach(page.runs) { run in
                            Button {
                                Task { await select(run) }
                            } label: {
                                VStack(alignment: .leading) {
                                    Text("Run \(run.number) · \(run.status) · \(run.changedFiles) files")
                                    Text(run.capturedAt).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        if page.runs.isEmpty { Text("No more saved runs.") }
                        if page.runs.count == 30, let last = page.runs.last {
                            Button("Older runs") { Task { await load(before: last.id) } }
                        }
                    }
                }
                if page != nil || failure != nil { Button("Recent runs") { Task { await load() } } }
            }
            .disabled(busy)
            .navigationTitle("Code checkpoints")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.disabled(busy) } }
        }
        .interactiveDismissDisabled(busy)
        .task { await load() }
        .onChange(of: store.connection?.instanceId) { _, id in if id != host { dismiss() } }
    }

    @ViewBuilder private var choices: some View {
        if let checkpoints {
            Section {
                if let before = checkpoints.before { snapshot("Before this turn", key: "before", commit: before.commit) }
                if let after = checkpoints.after {
                    snapshot("After this turn", key: "after", commit: after.commit)
                    Text("Files changed during this turn · \(after.changedFiles)")
                }
            } footer: {
                Text("Create a separate Git worktree on the host. It can include uncommitted files. The working checkout stays in place.")
            }
        }
    }

    private func snapshot(_ label: String, key: String, commit: String) -> some View {
        Button("\(label) · \(commit.prefix(10))") { Task { await restore(key, commit: commit) } }
    }

    private func perform(_ operation: @MainActor (BackendClient) async throws -> Void) async {
        guard !busy else { return }
        guard let api = store.api, api.record.instanceId == host, store.connection?.fullControl == true else {
            failure = "Reconnect to the original host."
            return
        }
        busy = true
        failure = nil
        defer { busy = false }
        do { try await operation(api) }
        catch { failure = error.localizedDescription }
    }

    private func load(before: String? = nil) async {
        await perform { api in
            var body = ["action": "list", "threadId": thread]
            body["beforeRunId"] = before
            let next: Page = try await api.postResult(endpoint, body)
            guard store.api === api else { throw TotError.message("The host changed.") }
            page = next
            selected = nil
            checkpoints = nil
            recovery = nil
        }
    }

    private func select(_ run: Page.Run) async {
        await perform { api in
            let result: Checkpoints = try await api.postResult(endpoint, ["action": "snapshots", "threadId": thread, "runId": run.id])
            guard store.api === api else { throw TotError.message("The host changed.") }
            selected = run
            checkpoints = result
        }
    }

    private func restore(_ key: String, commit: String) async {
        await perform { api in
            guard let selected else { return }
            var body = ["action": "restore", "threadId": thread, "runId": selected.id]
            body["snapshot"] = key
            body["expectedCommit"] = commit
            let receipt: Recovery = try await api.postResult(endpoint, body)
            guard store.api === api else { throw TotError.message("The host changed.") }
            recovery = receipt
        }
    }
}

extension TotStore {
    /// Copy claimed files to fresh upload IDs. Never attach another message's
    /// originals or leave unclaimed copies behind after a draft conflict.
    func copySentPrompt(photos: [Photo],
                        accept: ([Photo]) throws -> Void) async throws {
        guard let api, connection?.canChat == true else { throw TotError.message("Connect to edit this message.") }
        var copied: [Photo] = []
        do {
            for photo in photos {
                let data = try await api.media(photo.url)
                try Task.checkCancellation()
                guard self.api === api else { throw TotError.message("The host changed.") }
                copied.append(try await api.upload(data, name: photo.name, mime: photo.mimeType))
            }
            try Task.checkCancellation()
            guard self.api === api, connection?.canChat == true else { throw TotError.message("The host changed.") }
            try accept(copied)
        } catch {
            for file in copied { try? await api.post("/api/photo/discard", ["id": file.id]) }
            throw error
        }
    }
}
