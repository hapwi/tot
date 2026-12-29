import SwiftUI

enum TotSection: String, Identifiable {
    case chats, review, threads, limits, terminals, settings
    var id: String { rawValue }
}

private struct TerminalCount: Decodable, Sendable {
    struct Row: Decodable, Sendable { let status: String }
    let runningCount: Int?
    let terminals: [Row]?
}

extension BackendClient {
    func runningTerminalCount() async throws -> Int? {
        let response: TerminalCount = try await get("/api/terminals?count=1")
        return response.runningCount ?? response.terminals?.filter { ["running", "starting"].contains($0.status) }.count
    }
}

struct AgentTerminalsView: View {
    private struct Snapshot: Decodable, Sendable {
        let terminals: [AgentTerminal]
        let canStop: Bool
    }

    @Environment(TotStore.self) private var store
    @State private var snapshot: Snapshot?
    @State private var error: String?
    @State private var closing: String?
    @State private var inspecting: AgentTerminal?
    @State private var requestID = UUID()

    var body: some View {
        List {
            if let error { Text(error).foregroundStyle(.secondary) }
            if let snapshot {
                if snapshot.terminals.isEmpty {
                    ContentUnavailableView("No agent terminals", systemImage: "terminal")
                }
                ForEach(snapshot.terminals) { terminal in
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(terminal.name).font(.headline)
                            Text([terminal.project, terminal.owner].compactMap { $0 }.joined(separator: " · "))
                                .font(.subheadline).foregroundStyle(.secondary)
                            Text(terminal.status.capitalized + (terminal.exitCode.map { " · Exit " + String($0) } ?? ""))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if snapshot.canStop {
                            let action = terminal.active ? "Stop" : "Close"
                            ViewThatFits(in: .horizontal) {
                                HStack { controls(for: terminal, action: action) }
                                VStack { controls(for: terminal, action: action) }
                            }
                            .buttonStyle(.bordered)
                        }
                    }
                }
            } else if error == nil { ProgressView("Loading terminals…") }
        }
        .navigationTitle("Terminals")
        .refreshable { await load() }
        .sheet(item: $inspecting) { terminal in
            TerminalOutputView(terminal: terminal)
        }
        .task(id: store.connection?.instanceId) {
            inspecting = nil
            snapshot = nil
            error = nil
            repeat {
                await load()
                try? await Task.sleep(for: .seconds(5))
            } while !Task.isCancelled
        }
    }
    @ViewBuilder private func controls(for terminal: AgentTerminal, action: String) -> some View {
        Button("Output") { inspecting = terminal }
            .accessibilityLabel("Show output for " + terminal.name)
        Button(action, role: .destructive) { Task { await stop(terminal) } }
            .disabled(closing != nil)
            .accessibilityLabel(action + " " + terminal.name)
    }

    private func load() async {
        guard let api = store.api else { return }
        let ticket = UUID()
        requestID = ticket
        do {
            let data: Snapshot = try await api.get("/api/terminals")
            guard !Task.isCancelled, store.api === api, requestID == ticket else { return }
            snapshot = data
            error = nil
            if let inspecting, !data.canStop || !data.terminals.contains(where: { $0.id == inspecting.id }) {
                self.inspecting = nil
                error = data.canStop ? "The terminal closed or restarted." : "Terminal output requires full control."
            }
        } catch {
            guard !Task.isCancelled, store.api === api, requestID == ticket else { return }
            var message = error.localizedDescription
            if case TotError.http(let status, let detail) = error,
               status == 404 || (status == 403 && detail == "This device has not been approved for this action."),
               api.record.scopes.contains("read") {
                struct Identity: Decodable, Sendable {
                    struct Host: Decodable, Sendable { let version: String }
                    let host: Host
                }
                if let identity: Identity = try? await api.get("/api/machines?identity=1"),
                   identity.host.version.compare("0.40.0", options: .numeric) == .orderedAscending {
                    message = "Your host is running Tot " + identity.host.version + ". Update the host to 0.40.0 or later to view its terminals."
                }
            }
            guard !Task.isCancelled, store.api === api, requestID == ticket else { return }
            inspecting = nil
            snapshot = nil
            self.error = message
        }
    }
    private func stop(_ row: AgentTerminal) async {
        guard let api = store.api, closing == nil, snapshot?.canStop == true,
              snapshot?.terminals.contains(where: { $0.id == row.id }) == true else { return }
        closing = row.id
        defer { closing = nil }
        do {
            try await api.post("/api/terminals/stop", row.stopRequest)
            guard store.api === api else { return }
            await load()
        } catch {
            guard store.api === api else { return }
            if case TotError.http(409, _) = error { await load() }
            if store.api === api { self.error = error.localizedDescription }
        }
    }
}

private struct TerminalOutputView: View {
    let terminal: AgentTerminal
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var value: AgentTerminalOutput?
    @State private var etag: String?
    @State private var error: String?
    @State private var query = ""
    @State private var frozen = false

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(status).font(.subheadline).foregroundStyle(.secondary)
                    Spacer()
                    Button(frozen ? "Resume" : "Freeze") { frozen.toggle() }
                        .accessibilityHint("Pauses updates to this view. The process keeps running.")
                        .disabled(value == nil)
                }
                .padding(.horizontal)
                if let error {
                    ContentUnavailableView("Output unavailable", systemImage: "exclamationmark.triangle",
                                           description: Text(error))
                } else if let value {
                    let text = value.lines(matching: query)
                    if text.isEmpty {
                        ContentUnavailableView(value.output.isEmpty ? "No output yet" : "No matching lines",
                                               systemImage: "terminal")
                    } else {
                        ScrollView {
                            Text(verbatim: text)
                                .font(.system(.footnote, design: .monospaced))
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal)
                        }
                        .defaultScrollAnchor(.bottom, for: .initialOffset)
                    }
                } else {
                    ProgressView("Loading output…").frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .navigationTitle(terminal.name)
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, prompt: "Filter lines")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .task(id: frozen || phase != .active) {
            guard !frozen, phase == .active, let api = store.api, let path = terminal.outputPath else { return }
            while !Task.isCancelled {
                do {
                    let next = try await api.getIfChanged(AgentTerminalOutput.self, path: path, etag: etag)
                    guard !Task.isCancelled, store.api === api else { return }
                    if let next { value = next.0; etag = next.1 }
                    error = nil
                    if let value, value.status != "starting" && value.status != "running" { return }
                } catch {
                    guard !Task.isCancelled, store.api === api else { return }
                    value = nil
                    etag = nil
                    self.error = error.localizedDescription
                    if case TotError.http(401, _) = error { return }
                    if case TotError.http(403, _) = error { return }
                    if case TotError.http(404, _) = error { return }
                }
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private var status: String {
        if frozen { return "Updates paused" }
        if let code = value?.exitCode { return "Exit \(code)" }
        return (value?.status ?? terminal.status).capitalized
    }
}
