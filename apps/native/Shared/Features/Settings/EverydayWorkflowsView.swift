import SwiftUI

struct EverydayWorkflowsView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var catalog: Catalog?
    @State private var saved: [SavedPrompt] = []
    var onPrepared: (() -> Void)?
    @State private var removing: SavedPrompt?
    @State private var saving = false
    @State private var notice: String?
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
            if loading { ProgressView("Loading workflows…") }
            if let error { Text(error).foregroundStyle(.red) }
            if let notice { Text(notice).foregroundStyle(.secondary).accessibilityAddTraits(.updatesFrequently) }
            Section("Your draft") {
                Button("Save draft text for later", systemImage: "bookmark") { Task { await saveDraft() } }
                    .disabled(!canSave || saving)
                Text("Text-only drafts can be saved without sending or clearing them. Drafts with attachments, replies or task references stay in the composer.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if let catalog {
                Section("Everyday workflows") {
                    ForEach(catalog.workflows) { workflow in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(workflow.title).font(.headline)
                            Text(workflow.description).font(.subheadline).foregroundStyle(.secondary)
                            Text("Uses: \(workflow.requires)").font(.caption).foregroundStyle(.secondary)
                            Button(store.composerText.isEmpty ? "Prepare request" : "Add to draft") { prepare(workflow.prompt) }.disabled(store.connection?.canChat != true || store.draft.pending != nil)
                        }.padding(.vertical, 4)
                    }
                }
                Section("Apps & connections") {
                    Text(catalog.connectionNotice).font(.footnote).foregroundStyle(.secondary)
                    ForEach(catalog.connections) { connection in
                        LabeledContent(connection.name ?? connection.id, value: connection.state.capitalized)
                    }
                    if catalog.connections.isEmpty { Text("No installed apps reported by the selected provider.").foregroundStyle(.secondary) }
                    Text("Manage apps and provider sign-ins on your Tot host. Requests check actual access before using a service.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            Section("Saved prompts · shared with your other devices") {
                if saved.isEmpty && !loading { Text("No saved prompts yet.").foregroundStyle(.secondary) }
                ForEach(saved) { entry in
                    VStack(alignment: .leading, spacing: 8) {
                        Button { prepare(entry.prompt) } label: {
                            Text(entry.prompt.isEmpty ? "Attachment prompt" : entry.prompt).lineLimit(3).foregroundStyle(.primary)
                        }.disabled(store.connection?.canChat != true || store.draft.pending != nil || !entry.canPrepare)
                        if !entry.canPrepare {
                            Text("Contains attachments. Open this prompt on desktop to restore the complete request.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        Button("Remove saved prompt", role: .destructive) { removing = entry }
                            .font(.caption).disabled(store.connection?.canChat != true || saving)
                    }
                }
            }
        }.navigationTitle("Workflows & connections")
            .task { await reload() }.refreshable { await reload() }
            .confirmationDialog("Remove this saved prompt from all connected devices?", isPresented: Binding(
                get: { removing != nil }, set: { if !$0 { removing = nil } }
            ), titleVisibility: .visible) {
                if let entry = removing {
                    Button("Remove saved prompt", role: .destructive) { Task { await remove(entry) } }
                }
            }
    }
    private func prepare(_ prompt: String) {
        guard store.connection?.canChat == true, store.draft.pending == nil else { return }
        store.composerText = store.composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? prompt : store.composerText + "\n\n" + prompt
        if let onPrepared { onPrepared() } else { dismiss() }
    }
    private var canSave: Bool {
        store.connection?.canChat == true && store.draft.pending == nil && !store.composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        store.draft.photos.isEmpty && store.draft.reply == nil && store.draft.task == nil
    }
    private func saveDraft() async {
        guard canSave, !saving, let api = store.api else { return }
        saving = true; defer { saving = false }
        do {
            try await api.post("/api/prompt-stash", ["put": [[
                "id": UUID().uuidString, "createdAt": ISO8601DateFormatter().string(from: Date()),
                "prompt": store.composerText, "attachments": [], "droppedImageNames": []
            ]]])
            notice = "Saved across your devices. Your draft is still in the composer."
            await reload()
        } catch { self.error = error.localizedDescription }
    }
    private func remove(_ entry: SavedPrompt) async {
        guard store.connection?.canChat == true, !saving, let api = store.api else { return }
        saving = true; defer { saving = false; removing = nil }
        do {
            try await api.post("/api/prompt-stash", ["remove": [entry.id]])
            await reload()
        } catch { self.error = error.localizedDescription }
    }
    private func reload() async {
        guard let api = store.api else { return }
        loading = true; defer { loading = false }
        do {
            let stash: SavedPrompt.Stash = try await api.get("/api/prompt-stash")
            guard store.api === api else { return }
            saved = stash.entries ?? []; error = nil
            catalog = try await api.get("/api/workflows")
        } catch { self.error = error.localizedDescription }
    }
}

struct RoutinesView: View {
    @Environment(TotStore.self) private var store
    @State private var catalog: RoutineCatalog?
    @State private var loading = false
    @State private var error: String?

    var body: some View {
        List {
            Section {
                Text("Ask Tot in chat to create, change or pause a routine. Viewing schedules here does not change them.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if loading { ProgressView("Loading routines…") }
            if let error { Text(error).foregroundStyle(.red) }
            if let catalog {
                if catalog.routines.isEmpty { Text("No routines yet. Ask Tot to set one up in chat.") }
                ForEach(catalog.routines) { routine in
                    NavigationLink {
                        List {
                            Section("Request") { Text(routine.prompt).textSelection(.enabled) }
                            Section("Schedule") {
                                schedule(routine)
                                LabeledContent("Latest status", value: routine.lastRunStatus.capitalized)
                                if let error = routine.lastError { Text(error).foregroundStyle(.red) }
                            }
                            Section("Recent runs") {
                                let runs = catalog.histories?[routine.id] ?? []
                                if runs.isEmpty { Text("No recorded runs.").foregroundStyle(.secondary) }
                                ForEach(runs) { run in
                                    VStack(alignment: .leading, spacing: 8) {
                                        Text(run.status.capitalized).font(.headline)
                                        timestamp(run.scheduledFor)
                                        if let error = run.error { Text(error).foregroundStyle(.red) }
                                        if let outcome = run.outcome {
                                            Text(outcome.text).textSelection(.enabled)
                                            Text(outcome.delivered ? "Delivered to conversation" : "Delivery unconfirmed")
                                                .font(.caption).foregroundStyle(.secondary)
                                        }
                                    }.padding(.vertical, 4)
                                }
                            }
                        }.navigationTitle(routine.title).inlineNavigationTitle()
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(routine.title).font(.headline)
                            schedule(routine).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }.navigationTitle("Routines")
            .task { await reload() }.refreshable { await reload() }
    }
    @ViewBuilder private func schedule(_ routine: RoutineCatalog.Routine) -> some View {
        Text(routine.enabled ? "Enabled" : "Paused")
        if routine.schedule.type == "fixed_time", let time = routine.schedule.timeOfDay {
            Text("At \(time) · \(routine.timeZone)")
            if let days = routine.schedule.weekdays {
                Text(days.map { ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][max(0, min(6, $0))] }.joined(separator: ", "))
            } else { Text("Every day") }
        } else if let milliseconds = routine.schedule.everyMs {
            Text("Every \((milliseconds / 60000).formatted()) minutes · \(routine.timeZone)")
        }
        if let next = routine.nextRunAt {
            HStack { Text("Next"); timestamp(next) }
        }
        if let persona = routine.actAs { Text("Act As · \(store.personaName(persona))") }
    }
    @ViewBuilder private func timestamp(_ value: String) -> some View {
        if let date = NativeTimestampParser.parse(value) {
            Text(date, format: .dateTime.month().day().hour().minute().timeZone())
        } else { Text(value) }
    }
    private func reload() async {
        guard !loading, let api = store.api else { return }
        loading = true; defer { loading = false }
        do {
            let next: RoutineCatalog = try await api.get("/api/routines?includeHistory=1")
            guard store.api === api else { return }
            catalog = next; error = nil
        } catch { self.error = error.localizedDescription }
    }
}
