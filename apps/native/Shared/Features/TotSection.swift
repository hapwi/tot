import SwiftUI

enum TotSection: String, Identifiable {
    case tasks, limits, terminals, settings
    var id: String { rawValue }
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
            if !Task.isCancelled { self.error = error.localizedDescription }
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
