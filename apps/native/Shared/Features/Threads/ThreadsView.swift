import SwiftUI

/// Workers in this Tot host’s own environment.
struct ThreadsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scene
    @State private var flightReadError: String?
    var inFlightOnly = false
    var openChannel: ((TotStore.PhoneChannel) -> Void)? = nil

    private var projectFlight: [PersonaActivity] { inFlightOnly ? store.phoneFlightProjects : [] }

    private var workers: [Agent] {
        inFlightOnly ? store.localWorkers.filter { $0.isExecuting || $0.attention == "approval" || $0.attention == "question" } : store.localWorkers
    }

    var body: some View {
        Group {
            if inFlightOnly { flightList }
            else {
                List {
                    if let error = store.localWorkerError {
                        Text(error).foregroundStyle(theme.destructive).listRowBackground(theme.card)
                    }
                    ForEach(workers) { agent in
                        NavigationLink(value: agent.reference) { ProjectWorkerRow(agent) }
                    }.listRowBackground(theme.card)
                }.phoneListSurface()
            }
        }
        .overlay {
            if workers.isEmpty && projectFlight.isEmpty && flightReadError == nil && (!inFlightOnly || store.personaActivity.isEmpty) && store.localWorkerError == nil {
                ContentUnavailableView(inFlightOnly ? "No work in flight" : "No active workers", systemImage: "person.2")
            }
        }
        .preference(key: FullHeightDetail.self, value: !inFlightOnly)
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
            if !inFlightOnly {
                PhoneToolbarActions {
                    Button { Task { await refresh() } } label: {
                        PhoneToolbarSymbol(title: "Refresh", name: "arrow.clockwise")
                    }
                }
            }
        }
    }

    private var flightList: some View {
        let projects = projectFlight
        let grouped = Set(projects.flatMap { project in
            project.workers.filter(\.isWorking).map(\.id) + project.threads.map(\.id)
        })
        let agentsById = Dictionary(grouping: workers, by: \.threadId)
        return ActivityDrawerContent {
            if let error = store.localWorkerError {
                Text(error).foregroundStyle(theme.destructive)
            }
            if let environment = store.personaEnvironment {
                ForEach(store.personaActivity) { persona in
                    ForEach(persona.visibleThreads.filter(isActive)) { thread in
                        if let openChannel, let channel = store.phonePersonas.first(where: { $0.id == persona.id }),
                           store.phoneThread(for: channel)?.threadId == thread.id {
                            Button { openChannel(channel) } label: { flightRow(persona.name, status: thread.statusLabel) }
                                .buttonStyle(.plain)
                        } else {
                            NavigationLink(value: thread.reference(title: persona.name, environment: environment)) {
                                flightRow(persona.name, status: thread.statusLabel)
                            }.buttonStyle(.plain)
                        }
                    }
                }
                ForEach(projects) { project in
                    projectGroup(project, environment: environment, agentsById: agentsById)
                }
            }
            ForEach(workers.filter { !grouped.contains($0.threadId) }) { agent in
                NavigationLink(value: agent.reference) {
                    ActivityDrawerRow { ProjectWorkerRow(agent) }
                }.buttonStyle(.plain)
            }
            if let flightReadError {
                Text(flightReadError).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
            }
        }
    }

    private func isActive(_ thread: PersonaActivity.Thread) -> Bool {
        thread.isWorking || thread.needsInput || thread.waitingForWorkers == true
    }

    private func projectGroup(_ project: PersonaActivity, environment: String, agentsById: [String: [Agent]]) -> some View {
        let channel = store.phoneChannel(forProjectBot: project.id)
        let activeWorkers = project.workers.filter(\.isWorking)
        let otherThreads = project.visibleThreads.filter { $0.id != project.mainProjectThreadId && isActive($0) }
        let mainThread = project.mainProjectThread
        let count = activeWorkers.count + otherThreads.count + (mainThread.map {
            $0.isWorking || $0.needsInput ? 1 : 0
        } ?? 0)
        let canOpen = (channel != nil && openChannel != nil) || mainThread != nil
        let header = ActivityProjectHeader(projectId: channel?.projectId, title: project.name,
                                           count: count, status: mainThread?.statusLabel,
                                           running: mainThread?.isWorking == true,
                                           needsInput: mainThread?.needsInput == true, opens: canOpen)
        return ActivityDrawerCard {
            if let channel, let openChannel {
                Button { openChannel(channel) } label: { header }.buttonStyle(.plain)
            } else if let mainThread {
                NavigationLink(value: mainThread.reference(title: project.name, environment: environment)) {
                    header
                }.buttonStyle(.plain)
            } else { header }
            ForEach(otherThreads) { thread in
                NavigationLink(value: thread.reference(title: thread.title ?? project.name, environment: environment)) {
                    ActivityDrawerRow { flightRow(thread.title ?? "Project bot", status: thread.statusLabel) }
                }.buttonStyle(.plain)
            }
            ForEach(activeWorkers) { worker in
                let reference = WorkerReference(threadId: worker.threadId, environmentId: environment,
                                                title: worker.title, status: worker.status,
                                                driverKind: worker.driverKind, model: worker.model,
                                                reasoningLabel: worker.reasoningLabel, projectTitle: project.name)
                NavigationLink(value: reference) {
                    ActivityDrawerRow {
                        if let agent = agentsById[worker.threadId]?.first(where: { $0.environmentId == environment }) {
                            ProjectWorkerRow(agent)
                        } else {
                            ProjectWorkerRow(worker)
                        }
                    }
                }.buttonStyle(.plain)
            }
        }
    }

    private func flightRow(_ title: String, status: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.tot(.body, weight: .medium)).lineLimit(2)
            Text(status).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
        }.padding(.vertical, 2)
    }

    private func readFlight() async {
        guard inFlightOnly, let api = store.api else { return }
        let refreshed = await store.refreshPhoneActivity()
        guard store.api === api, !Task.isCancelled else { return }
        flightReadError = refreshed ? nil : "Couldn’t refresh project activity. Pull down to retry."
    }

    private func refresh() async {
        do { try await store.refresh() }
        catch { store.error = error.localizedDescription }
        await readFlight()
    }
}
