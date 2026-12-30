import SwiftUI

/// Workers in this Tot host’s own environment.
struct ThreadsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scene
    @State private var flightReadError: String?
    @State private var workerAction: Agent?
    var inFlightOnly = false
    var openChannel: ((TotStore.PhoneChannel) -> Void)? = nil

    private var projectFlight: [PersonaActivity] { inFlightOnly ? store.phoneFlightProjects : [] }

    private var workers: [Agent] {
        inFlightOnly ? store.phoneFlightWorkers : store.localWorkers
    }

    var body: some View {
        let unavailable = inFlightOnly && (store.phase != "Connected" || store.restoredSnapshot)
        return Group {
            if unavailable {
                ContentUnavailableView("Activity unavailable", systemImage: "circle.dotted",
                                       description: Text("Waiting for the Tot host."))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(theme.activityPanel)
            } else if inFlightOnly {
                flightList
            } else {
                List {
                    if let error = store.localWorkerError {
                        Text(error).foregroundStyle(theme.destructive).listRowBackground(theme.card)
                    }
                    ForEach(workers) { agent in
                        NavigationLink(value: agent.reference) { ProjectWorkerRow(agent) }
                    }.listRowBackground(theme.card)
                }.phoneListSurface().refreshable { await refresh() }
            }
        }
        .overlay {
            if !unavailable && (inFlightOnly ? store.phoneFlightIsEmpty : workers.isEmpty) &&
                flightReadError == nil && store.localWorkerError == nil {
                if inFlightOnly && store.phoneUnfinishedWork == nil {
                    ProgressView("Checking activity…")
                } else {
                    ContentUnavailableView(inFlightOnly ? "No work in flight" : "No active workers",
                                           systemImage: inFlightOnly ? "circle.dotted" : "person.2")
                }
            }
        }
        .preference(key: FullHeightDetail.self, value: !inFlightOnly)
        .navigationTitle(inFlightOnly ? "In flight" : "Workers")
        .task(id: scene) {
            guard scene == .active, store.api != nil || inFlightOnly && store.phoneDrawerAPI != nil else { return }
            await refresh()
            while inFlightOnly && !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard !Task.isCancelled else { return }
                await readFlight()
            }
        }
        .workerActionDialog(action: $workerAction)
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
        let environment = store.personaEnvironment
        let agentsById = Dictionary(grouping: workers, by: \.threadId)
        let grouped = Set(projects.flatMap { project in
            project.workers.filter(\.isInFlight).map(\.id) + project.threads.map(\.id)
        } + store.personaActivity.flatMap { $0.visibleThreads.filter(\.isInFlight).map(\.id) })
        let extraAgents = workers.filter { !grouped.contains($0.threadId) }
        let activity = store.composerActivity()
        let extraWorkers = activity.workers.filter { worker in
            !extraAgents.contains { $0.reference.id == worker.id } &&
                (worker.environmentId != environment || !grouped.contains(worker.threadId))
        }
        let listed = Set(workers.map { $0.reference.id } + activity.workers.map(\.id))
        let children = activity.children.filter { child in
            child.childThreadId.map { !listed.contains("\(environment ?? ""):\($0)") && !grouped.contains($0) } ?? true
        }
        return ActivityDrawerContent {
            if let plan = store.phoneWorkPlan, !plan.items.isEmpty, let environment {
                ActivityDrawerCard {
                    WorkPlanView(plan: plan, environment: environment)
                        .id(environment)
                }
            }
            if let unfinished = store.phoneUnfinishedWork, !unfinished.isEmpty {
                ActivityDrawerCard {
                    ForEach(unfinished) { work in unfinishedRow(work, environment: environment) }
                }
            }
            if let error = store.localWorkerError {
                Text(error).foregroundStyle(theme.destructive)
            }
            if let environment = store.personaEnvironment {
                ForEach(store.personaActivity) { persona in
                    ForEach(persona.visibleThreads.filter(\.isInFlight)) { thread in
                        if let openChannel, let channel = store.phonePersonas.first(where: { $0.id == persona.id }),
                           store.phoneThread(for: channel)?.threadId == thread.id {
                            Button { openChannel(channel) } label: {
                                ActivityDrawerRow { flightRow(persona.name, status: thread.statusLabel) }
                            }.buttonStyle(.plain)
                        } else {
                            NavigationLink(value: thread.reference(title: persona.name, environment: environment)) {
                                ActivityDrawerRow { flightRow(persona.name, status: thread.statusLabel) }
                            }.buttonStyle(.plain)
                        }
                    }
                }
                ForEach(projects) { project in
                    if project.threads.contains(where: \.isInFlight) ||
                        project.workers.contains(where: { $0.isInFlight && $0.snooze == nil }) {
                        projectGroup(project, environment: environment, agentsById: agentsById)
                    }
                }
            }
            if !extraAgents.isEmpty || !extraWorkers.isEmpty || !children.isEmpty {
                ActivityDrawerCard {
                    ForEach(extraAgents) { agent in agentRow(agent) }
                    ForEach(extraWorkers) { worker in workerLink(worker) { ProjectWorkerRow(worker) } }
                    ForEach(children) { child in
                        if let environment, let threadId = child.childThreadId {
                            let worker = WorkerReference(threadId: threadId, environmentId: environment,
                                                         title: child.title, status: child.status)
                            workerLink(worker) { ProjectWorkerRow(worker) }
                        } else {
                            flightRow(child.title, status: "Working")
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .padding(.horizontal, 10)
                        }
                    }
                }
            }
            if let environment, projects.contains(where: { $0.workers.contains { $0.snooze != nil } }) {
                ActivityDrawerCard {
                    SnoozedWorkerHeading()
                    ForEach(projects) { project in
                        ForEach(project.workers.filter { $0.snooze != nil }) { worker in
                            workerLink(worker.reference(environment: environment, project: project.name)) {
                                ProjectWorkerRow(worker)
                            }
                        }
                    }
                }
            }
            if let flightReadError {
                Text(flightReadError).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
            }
        }
    }

    @ViewBuilder private func unfinishedRow(_ work: TotStore.FlightWork, environment: String?) -> some View {
        if work.target?.kind == "pull-request", let url = work.target?.url, url.scheme == "https" {
            Link(destination: url) {
                ActivityDrawerRow { unfinishedLabel(work) }
            }.buttonStyle(.plain)
                .accessibilityHint("Opens the pull request")
        } else if work.target?.kind == "worker", let threadId = work.target?.threadId, let environment {
            workerLink(WorkerReference(threadId: threadId, environmentId: environment,
                                       title: work.title, status: work.status)) {
                unfinishedLabel(work)
            }.accessibilityHint("Opens the worker thread")
        } else {
            unfinishedLabel(work)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .padding(.horizontal, 10)
        }
    }

    private func unfinishedLabel(_ work: TotStore.FlightWork) -> some View {
        let projectAndStatus = store.flightProjectName(work.projectId).map { "\($0) · \(work.status)" } ?? work.status
        return VStack(alignment: .leading, spacing: 3) {
            Text(work.title).font(.tot(.body, weight: .medium)).lineLimit(2)
            Text(projectAndStatus).font(.tot(.footnote))
                .foregroundStyle(work.status == "In review" ? theme.mutedForeground : theme.waiting)
            Text(work.reason).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }

    private func pausedWorker<Content: View>(_ paused: Bool, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            content()
            if paused {
                Text("Waiting to resume.").font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
            }
        }
    }

    private func projectGroup(_ project: PersonaActivity, environment: String, agentsById: [String: [Agent]]) -> some View {
        let channel = store.phoneChannel(forProjectBot: project.id)
        let activeWorkers = project.workers.filter { $0.isInFlight && $0.snooze == nil }
        let otherThreads = project.visibleThreads.filter { $0.id != project.mainProjectThreadId && $0.isInFlight }
        let mainThread = project.mainProjectThread
        let count = activeWorkers.count + otherThreads.count
        let showLeadStatus = !activeWorkers.contains { $0.statusLabel == mainThread?.statusLabel }
        let header = ActivityProjectHeader(projectId: channel?.projectId, title: project.name,
                                           count: count, status: showLeadStatus ? mainThread?.statusLabel : nil,
                                           running: mainThread?.isWorking == true,
                                           needsInput: mainThread?.needsInput == true)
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
                if let agent = agentsById[worker.threadId]?.first(where: { $0.environmentId == environment }) {
                    agentRow(agent)
                } else {
                    let reference = WorkerReference(threadId: worker.threadId, environmentId: environment,
                                                    title: worker.title, status: worker.status,
                                                    driverKind: worker.driverKind, model: worker.model,
                                                    reasoningLabel: worker.reasoningLabel, projectTitle: project.name,
                                                    expectsQuestion: worker.attention == "question")
                    workerLink(reference) { pausedWorker(worker.statusLabel == "Paused") { ProjectWorkerRow(worker) } }
                }
            }
        }
    }

    private func agentRow(_ agent: Agent) -> some View {
        var reference = agent.reference
        reference.expectsQuestion = agent.attention == "question"
        return workerLink(reference) { pausedWorker(agent.activityStatusLabel == "Paused") { ProjectWorkerRow(agent) } }
            .contextMenu {
                if store.canControl(agent) {
                    Button(agent.resumable == true ? "Resume work" : "Pause work",
                           systemImage: agent.resumable == true ? "play" : "pause") { workerAction = agent }
                }
            }
    }

    private func workerLink<Content: View>(_ worker: WorkerReference, @ViewBuilder content: @escaping () -> Content) -> some View {
        NavigationLink(value: worker) {
            ActivityDrawerRow { content() }
        }.buttonStyle(.plain)
    }

    private func flightRow(_ title: String, status: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.tot(.body, weight: .medium)).lineLimit(2)
            Text(status).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
        }.padding(.vertical, 2)
    }

    private func readFlight() async {
        guard inFlightOnly, let api = store.phoneDrawerAPI else { return }
        let refreshed = await store.refreshPhoneActivity(forDrawer: true)
        guard store.phoneDrawerAPI === api, !Task.isCancelled else { return }
        flightReadError = refreshed ? nil : "Couldn’t refresh project activity. Tot will retry automatically."
    }

    private func refresh() async {
        do { try await store.refresh(forFlightDrawer: inFlightOnly) }
        catch {
            guard !Task.isCancelled else { return }
            store.error = error.localizedDescription
        }
        guard !Task.isCancelled else { return }
        await readFlight()
    }
}
