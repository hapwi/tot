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
    private struct Session: Decodable, Identifiable, Sendable {
        let terminalId, threadId, name, owner, status: String
        let project: String?
        let exitCode: Int?
        var id: String { terminalId }
    }
    private struct Snapshot: Decodable, Sendable {
        let terminals: [Session]
        let canStop: Bool
    }

    @Environment(TotStore.self) private var store
    @State private var snapshot: Snapshot?
    @State private var error: String?
    @State private var closing: String?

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
                            Button(["running", "starting"].contains(terminal.status) ? "Stop" : "Close", role: .destructive) {
                                Task { await stop(terminal) }
                            }
                            .buttonStyle(.bordered)
                            .disabled(closing != nil)
                            .accessibilityLabel("Close " + terminal.name)
                        }
                    }
                }
            } else if error == nil { ProgressView("Loading terminals…") }
        }
        .navigationTitle("Terminals")
        .refreshable { await load() }
        .task(id: store.connection?.instanceId) {
            snapshot = nil
            error = nil
            repeat {
                await load()
                try? await Task.sleep(for: .seconds(5))
            } while !Task.isCancelled
        }
    }
    private func load() async {
        guard let api = store.api else { return }
        do {
            let data: Snapshot = try await api.get("/api/terminals")
            if !Task.isCancelled && store.api === api { snapshot = data; error = nil }
        } catch {
            guard !Task.isCancelled, store.api === api else { return }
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
            guard !Task.isCancelled, store.api === api else { return }
            snapshot = nil
            self.error = message
        }
    }
    private func stop(_ row: Session) async {
        guard let api = store.api, closing == nil else { return }
        closing = row.id
        defer { closing = nil }
        do {
            try await api.post("/api/terminals/stop", ["threadId":row.threadId,"terminalId":row.id])
            await load()
        } catch { self.error = error.localizedDescription }
    }
}
