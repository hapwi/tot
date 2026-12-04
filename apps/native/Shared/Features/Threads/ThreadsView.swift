import SwiftUI

/// Workers in this Tot host’s own environment.
struct ThreadsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scene
    @State private var projectFlight: [FlightProject] = []
    @State private var flightReadError: String?
    private struct FlightProject: Decodable, Identifiable, Sendable {
        let id, name: String
        let workers: [PersonaActivity.Worker]?
        let threads: [PersonaActivity.Thread]?
        var liveWorkers: [PersonaActivity.Worker] { (workers ?? []).filter(\.isWorking) }
        var liveThreads: [PersonaActivity.Thread] { (threads ?? []).filter { $0.isWorking || $0.needsInput } }
        var isActive: Bool { !liveWorkers.isEmpty || !liveThreads.isEmpty }
    }
    private struct FlightSnapshot: Decodable, Sendable {
        let projectBots: [FlightProject]
    }

    var inFlightOnly = false

    private var workers: [Agent] {
        inFlightOnly ? store.localWorkers.filter { $0.isExecuting || $0.attention == "approval" || $0.attention == "question" } : store.localWorkers
    }

    var body: some View {
        List {
            if let error = store.localWorkerError { Text(error).foregroundStyle(theme.destructive).listRowBackground(theme.card) }
            if inFlightOnly, let environment = store.personaEnvironment {
                ForEach(store.personaActivity) { persona in
                    ForEach(persona.visibleThreads.filter { $0.isWorking || $0.needsInput || $0.waitingForWorkers == true }) { thread in
                        NavigationLink(value: thread.reference(title: persona.name, environment: environment)) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(persona.name).font(.tot(.body, weight: .medium))
                                Text(thread.statusLabel).font(.tot(.footnote)).foregroundStyle(.secondary)
                            }
                        }
                        .listRowBackground(theme.card)
                    }
                }
            }
            if inFlightOnly, let environment = store.personaEnvironment {
                ForEach(projectFlight) { project in
                    Section {
                        ForEach(project.liveThreads) { thread in
                            NavigationLink(value: thread.reference(title: thread.title ?? project.name, environment: environment)) {
                                flightRow(thread.title ?? "Project bot", status: thread.statusLabel)
                            }
                        }
                        ForEach(project.liveWorkers) { worker in
                            let reference = WorkerReference(threadId: worker.threadId, environmentId: environment,
                                                            title: worker.title, status: worker.status)
                            NavigationLink(value: reference) {
                                if let agent = workers.first(where: { $0.threadId == worker.threadId }) { row(agent) }
                                else { flightRow(worker.title, status: worker.status.capitalized) }
                            }
                        }
                    } header: {
                        Text(project.name).font(.tot(.subheadline, weight: .semibold))
                            .foregroundStyle(theme.foreground)
                    }
                    .listRowBackground(theme.card)
                }
            }
            let grouped = Set(projectFlight.flatMap { $0.liveWorkers.map(\.id) + $0.liveThreads.map(\.id) })
            ForEach(workers.filter { !grouped.contains($0.threadId) }) { agent in
                NavigationLink(value: agent.reference) { row(agent) }
            }.listRowBackground(theme.card)
            if let flightReadError {
                Text(flightReadError).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
            }
        }.phoneListSurface()
        .overlay {
            if workers.isEmpty && projectFlight.isEmpty && flightReadError == nil && (!inFlightOnly || store.personaActivity.isEmpty) && store.localWorkerError == nil {
                ContentUnavailableView(inFlightOnly ? "No work in flight" : "No active workers", systemImage: "person.2")
            }
        }
        .preference(key: FullHeightDetail.self, value: true)
        .navigationTitle(inFlightOnly ? "In flight" : "Workers")
        .task(id: scene) {
            guard scene == .active else { return }
            await refresh()
            while inFlightOnly && !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard !Task.isCancelled else { return }
                await readFlight()
            }
        }
        .refreshable { await refresh() }
        .toolbar {
            PhoneToolbarActions {
                Button { Task { await refresh() } } label: {
                    PhoneToolbarSymbol(title: "Refresh", name: "arrow.clockwise")
                }
            }
        }
    }

    private func row(_ agent: Agent) -> some View {
        let metadata = [agent.activityStatusLabel, agent.projectTitle, agent.model].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }.joined(separator: " · ")
        return HStack(spacing: 12) {
            ProviderMark(driver: agent.driverKind, size: 22)
                .frame(width: 28, height: 28)
            VStack(alignment: .leading, spacing: 4) {
                Text(agent.title).font(.tot(.body, weight: .medium)).lineLimit(2)
                Text(metadata).font(.tot(.footnote)).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private func flightRow(_ title: String, status: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.tot(.body, weight: .medium)).lineLimit(2)
            Text(status).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
        }.padding(.vertical, 2)
    }

    private func readFlight() async {
        guard inFlightOnly, let api = store.api else { return }
        do {
            let live: FlightSnapshot = try await api.get("/api/act-as")
            guard store.api === api && !Task.isCancelled else { return }
            projectFlight = live.projectBots.filter(\.isActive)
            flightReadError = nil
        } catch {
            guard store.api === api && !Task.isCancelled else { return }
            flightReadError = "Couldn’t refresh project activity. Pull down to retry."
        }
    }

    private func refresh() async {
        do { try await store.refresh() }
        catch { store.error = error.localizedDescription }
        await readFlight()
    }
}
