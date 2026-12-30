import SwiftUI

struct RunCheckpoints: View {
    private struct Page: Decodable, Sendable {
        struct Run: Decodable, Sendable, Identifiable {
            let runId, status, capturedAt: String
            let number, changedFiles: Int
            let preview: String?
            var id: String { runId }
            var title: String {
                let text = (preview ?? "").split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
                if text.isEmpty { return "Request \(number)" }
                return String(text.prefix(120)) + (text.count > 120 ? "…" : "")
            }
            var dateLabel: String {
                let date = NativeTimestampParser.parse(capturedAt)
                return date?.formatted(date: .abbreviated, time: .shortened) ?? capturedAt
            }
        }
        let runs: [Run]
    }
    private struct Checkpoints: Decodable, Sendable {
        struct Snapshot: Decodable, Sendable { let commit: String; let changedFiles: Int; let paths: [String]? }
        let before, after: Snapshot?
    }
    private struct Recovery: Decodable, Sendable { let path, branch: String; let existing: Bool }

    let host: String
    let thread: String
    @Environment(\.dismiss) private var dismiss
    @Environment(TotStore.self) private var store
    @State private var older = false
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
                if selected != nil || older || failure != nil { Button("Back to recent requests") { Task { await load() } } }
                if let failure { Text(failure).foregroundStyle(.red) }
                if busy { ProgressView().accessibilityLabel("Contacting host") }
                if let recovery {
                    Section(recovery.existing ? "Copy already available" : "Copy created on the host computer") {
                        Text(recovery.path).textSelection(.enabled)
                        Text(recovery.branch).textSelection(.enabled)
                    }
                } else {
                    if let selected {
                        Section {
                            Text(selected.title)
                            Text("\(selected.dateLabel) · \(selected.status)").font(.caption).foregroundStyle(.secondary)
                        }
                        choices
                    } else if let page {
                        Text("Tot saves project files before and after each request. Choose a request to see what changed or make a separate copy.")
                            .foregroundStyle(.secondary)
                        ForEach(page.runs) { run in
                            Button {
                                Task { await select(run) }
                            } label: {
                                VStack(alignment: .leading) {
                                    Text(run.title).foregroundStyle(.primary).multilineTextAlignment(.leading)
                                    Text("\(changes(run.changedFiles)) · \(run.status) · \(run.dateLabel)").font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        if page.runs.isEmpty { Text("No saved versions here.") }
                        if page.runs.count == 30, let last = page.runs.last {
                            Button("Older requests") { Task { await load(before: last.id) } }
                        }
                    }
                }
            }
            .disabled(busy)
            .navigationTitle("Code history")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.disabled(busy) } }
        }
        .interactiveDismissDisabled(busy)
        .task { await load() }
        .onChange(of: store.connection?.instanceId) { _, id in if id != host { dismiss() } }
    }

    private func changes(_ count: Int) -> String {
        switch count {
        case 0: "No file changes"
        case 1: "1 file changed"
        default: "\(count) files changed"
        }
    }

    @ViewBuilder private var choices: some View {
        if let checkpoints {
            Section {
                Text("Make a copy in a separate folder on the host computer. Your current files stay untouched. Databases and online services aren’t included.")
                    .foregroundStyle(.secondary)
                if let before = checkpoints.before {
                    Button("Copy code from before this request") { Task { await restore("before", commit: before.commit) } }
                }
                if let after = checkpoints.after {
                    Button("Copy code from after this request") { Task { await restore("after", commit: after.commit) } }
                }
                DisclosureGroup("Git details") {
                    Text("Each copy uses a separate Git worktree and may include uncommitted changes.")
                    if let before = checkpoints.before { Text("Before · \(before.commit)").textSelection(.enabled) }
                    if let after = checkpoints.after { Text("After · \(after.commit)").textSelection(.enabled) }
                }
            }
            if let version = checkpoints.after ?? checkpoints.before {
                Section(changes(version.changedFiles)) {
                    if let paths = version.paths {
                        ForEach(paths, id: \.self) { path in Text(path).font(.callout).textSelection(.enabled) }
                        if paths.count < version.changedFiles {
                            Text("And \(version.changedFiles - paths.count) more").foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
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
            older = before != nil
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
