import SwiftUI

/// Native scrolling and navigation, with the same Rune palette and grouped layout in both drawers.
struct ActivityDrawerContent<Content: View>: View {
    @Environment(\.conversationTheme) private var theme
    var spacing: CGFloat = 12
    @ViewBuilder let content: () -> Content

    var body: some View {
        ScrollView {
            LazyVStack(spacing: spacing, content: content)
                .frame(maxWidth: 560)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity)
        }
        .background(theme.activityPanel)
        .accessibilityIdentifier("tot.activity-drawer.list")
    }
}

struct ActivityDrawerCard<Content: View>: View {
    @Environment(\.conversationTheme) private var theme
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(spacing: 2, content: content)
            .padding(4)
            .background(theme.activityWell, in: RoundedRectangle(cornerRadius: 13))
            .overlay {
                RoundedRectangle(cornerRadius: 13).strokeBorder(theme.activityBorder.opacity(0.55))
                    .allowsHitTesting(false)
            }
    }
}

struct ActivityProjectHeader: View {
    @Environment(\.conversationTheme) private var theme
    let projectId: String?
    let title: String
    var count: Int = 0
    var status: String? = nil
    var running = false
    var needsInput = false
    var opens = true

    var body: some View {
        HStack(spacing: 8) {
            ProjectIconView(projectId: projectId, size: 24, name: title)
            Text(title).font(.tot(.subheadline, weight: .semibold)).lineLimit(2)
            if count > 0 {
                Text(count, format: .number).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                    .accessibilityLabel("\(count) active")
            }
            Spacer(minLength: 4)
            if let status, running || needsInput {
                Circle().fill(needsInput ? theme.waiting : theme.settled)
                    .frame(width: 6, height: 6)
                    .accessibilityLabel(status)
            }
            if opens { ActivityDrawerChevron() }
        }
        .padding(.horizontal, 10)
        .frame(minHeight: 44)
        .background(theme.activityHeader, in: RoundedRectangle(cornerRadius: 9))
        .contentShape(Rectangle())
    }
}

private struct ActivityDrawerChevron: View {
    @Environment(\.conversationTheme) private var theme

    var body: some View {
        Image(systemName: "chevron.right")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(theme.mutedForeground)
            .accessibilityHidden(true)
    }
}

struct ActivityDrawerRow<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        HStack(spacing: 8) {
            content().frame(maxWidth: .infinity, alignment: .leading)
            ActivityDrawerChevron()
        }
        .padding(.horizontal, 10)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}

struct ProjectActivityView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.conversationTheme) private var theme
    @State private var snoozedExpanded = false
    @State private var settledExpanded = false
    @Environment(TotStore.self) private var store
    let group: ProjectActivity
    var openChannel: ((TotStore.PhoneChannel) -> Void)? = nil
    var team = false
    @State private var action: Agent?

    var body: some View {
        let current = store.projectActivity.first { $0.id == group.id }
        let shown = current ?? group
        let bot = store.projectBot(for: group) ?? shown.bot
        let threads = bot?.visibleThreads ?? []
        let main = bot?.mainProjectThread
        let channel = bot.flatMap { store.phoneChannel(forProjectBot: $0.id) }
        let known = Set(threads.map(\.id) + shown.agents.map(\.threadId))
        let snoozed = bot?.workers.filter { $0.snooze != nil } ?? []
        let snoozedIds = Set(snoozed.map(\.id))
        let retained = bot?.workers.filter { !known.contains($0.id) && !snoozedIds.contains($0.id) } ?? []
        let tracked = known.union(retained.map(\.id)).union(snoozedIds)
        let extraWorkers = channel.map { store.composerActivity(channel: $0).workers.filter {
            $0.environmentId == shown.environmentId && !tracked.contains($0.threadId)
        } } ?? []
        let botReferences = shown.environmentId.map { environment in
            threads.map { $0.reference(title: $0.title ?? shown.project ?? "Project bot", environment: environment) }
        } ?? []
        let references = botReferences + shown.agents.map { reference($0, in: shown) } + extraWorkers
        let teamKey = bot.flatMap { bot in
            team ? shown.environmentId.map { TotStore.PhoneTeamKey(botId: bot.id, environment: $0) } : nil
        }
        let historyState = teamKey.flatMap { store.phoneTeamHistory(for: $0) }
        let history = historyState?.workers?.filter { !tracked.contains($0.id) }
        ActivityDrawerContent(spacing: team ? 0 : 12) {
            ActivityDrawerCard {
                if let bot {
                    let header = ActivityProjectHeader(projectId: shown.projectId, title: bot.name,
                        status: main?.statusLabel, running: main?.isWorking == true,
                        needsInput: main?.needsInput == true,
                        opens: (channel != nil && openChannel != nil) || (main != nil && shown.environmentId != nil))
                    if let channel, let openChannel {
                        Button { openChannel(channel) } label: { header }
                            .buttonStyle(.plain).accessibilityHint("Open project bot chat")
                    } else if let environment = shown.environmentId, let main {
                        NavigationLink(value: main.reference(title: bot.name, environment: environment)) { header }
                            .buttonStyle(.plain).accessibilityHint("Open project bot")
                    } else { header }
                    if let environment = shown.environmentId {
                        ForEach(threads.filter { $0.id != main?.id }) { thread in
                            let title = thread.title ?? "Project bot"
                            NavigationLink(value: thread.reference(title: title, environment: environment)) {
                                ActivityDrawerRow {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(title).font(.tot(.body, weight: .medium)).lineLimit(2)
                                        Text(thread.statusLabel).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                                    }
                                }
                            }.buttonStyle(.plain)
                        }
                    }
                }
                ForEach(shown.agents.filter { !snoozedIds.contains($0.threadId) }) { agent in
                    NavigationLink(value: reference(agent, in: shown)) {
                        ActivityDrawerRow { ProjectWorkerRow(agent) }
                    }.buttonStyle(.plain)
                    .contextMenu {
                        if current != nil, store.canControl(agent) {
                            Button(agent.resumable == true ? "Resume work" : "Pause work",
                                   systemImage: agent.resumable == true ? "play" : "pause") { action = agent }
                        }
                    }
                }
                if let environment = shown.environmentId {
                    ForEach(retained) { worker in
                        let reference = WorkerReference(threadId: worker.threadId, environmentId: environment,
                                                        title: worker.title, status: worker.status,
                                                        driverKind: worker.driverKind, model: worker.model,
                                                        reasoningLabel: worker.reasoningLabel, projectTitle: shown.project,
                                                        expectsQuestion: worker.attention == "question")
                        NavigationLink(value: reference) {
                            ActivityDrawerRow { ProjectWorkerRow(worker) }
                        }.buttonStyle(.plain)
                    }
                }
                ForEach(extraWorkers) { worker in
                    NavigationLink(value: worker) {
                        ActivityDrawerRow { ProjectWorkerRow(worker) }
                    }.buttonStyle(.plain)
                }
            }.padding(.bottom, team ? 12 : 0)
            if let environment = shown.environmentId, !snoozed.isEmpty {
                ActivityDrawerCard {
                    if team {
                        teamHeading("Snoozed", count: snoozed.count, expanded: $snoozedExpanded)
                            .accessibilityIdentifier("tot.team.snoozed")
                    } else {
                        SnoozedWorkerHeading()
                    }
                    if !team || snoozedExpanded {
                        ForEach(snoozed) { worker in
                            NavigationLink(value: worker.reference(environment: environment, project: shown.project)) {
                                ActivityDrawerRow { ProjectWorkerRow(worker) }
                            }.buttonStyle(.plain)
                        }
                    }
                }.padding(.bottom, team ? 12 : 0)
            }
            if let teamKey {
                teamHeading("Settled", count: history?.count, expanded: $settledExpanded)
                    .background(theme.activityWell, in: UnevenRoundedRectangle(
                        topLeadingRadius: 13, bottomLeadingRadius: settledExpanded ? 0 : 13,
                        bottomTrailingRadius: settledExpanded ? 0 : 13, topTrailingRadius: 13))
                    .accessibilityIdentifier("tot.team.settled")
                if settledExpanded {
                    if let history, !history.isEmpty {
                        ForEach(history) { worker in
                            NavigationLink(value: worker.reference(environment: teamKey.environment, project: shown.project)) {
                                ActivityDrawerRow { ProjectWorkerRow(worker) }
                            }
                            .buttonStyle(.plain)
                            .background(theme.activityWell, in: UnevenRoundedRectangle(
                                bottomLeadingRadius: worker.id == history.last?.id ? 13 : 0,
                                bottomTrailingRadius: worker.id == history.last?.id ? 13 : 0))
                            .accessibilityIdentifier("tot.team.worker." + worker.id)
                        }
                    } else if history != nil {
                        Text("No settled workers").modifier(SettledEmptyRow())
                    } else if store.phase != "Connected" {
                        Text("Settled workers are unavailable while reconnecting").modifier(SettledEmptyRow())
                    } else if case .unavailable = historyState {
                        Button("Couldn’t load settled workers. Try again") { store.warmPhoneTeam(teamKey) }
                            .buttonStyle(.plain).modifier(SettledEmptyRow())
                    } else {
                        ProgressView("Loading settled workers…").modifier(SettledEmptyRow())
                    }
                }
            } else if current == nil && !team {
                Text("No longer in flight. The threads are still available.")
                    .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
            }
        }
        .navigationTitle(team ? "Project team" : group.project ?? "Project activity").inlineNavigationTitle()
        .task(id: store.phase == "Connected" ? teamKey : nil) {
            if let teamKey { store.warmPhoneTeam(teamKey) }
        }
        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
        .workerActionDialog(action: $action)
        .task(id: references.map(\.id)) {
            guard let api = store.api, let instance = store.connection?.instanceId else { return }
            for reference in references.prefix(5) { WorkerThreadCache.warm(reference, instance: instance, api: api) }
        }
    }

    private func teamHeading(_ title: String, count: Int?, expanded: Binding<Bool>) -> some View {
        Button {
            expanded.wrappedValue.toggle()
        } label: {
            HStack(spacing: 6) {
                Text(title).font(.tot(.subheadline, weight: .semibold))
                if let count {
                    Text(count, format: .number).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                }
                Spacer()
                Image(systemName: expanded.wrappedValue ? "chevron.down" : "chevron.forward")
                    .font(.system(size: 10, weight: .semibold)).foregroundStyle(theme.mutedForeground)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(count.map { "\(title) \($0)" } ?? title)
        .accessibilityValue(expanded.wrappedValue ? "Expanded" : "Collapsed")
    }

    private func reference(_ agent: Agent, in group: ProjectActivity) -> WorkerReference {
        WorkerReference(threadId: agent.threadId, environmentId: agent.environmentId ?? group.environmentId,
                        title: agent.title, status: agent.status, driverKind: agent.driverKind, model: agent.model,
                        reasoningLabel: agent.reasoning?.label, projectTitle: agent.projectTitle ?? group.project,
                        expectsQuestion: agent.attention == "question")
    }
}

private struct SettledEmptyRow: ViewModifier {
    @Environment(\.conversationTheme) private var theme

    func body(content: Content) -> some View {
        content.font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(theme.activityWell, in: UnevenRoundedRectangle(bottomLeadingRadius: 13, bottomTrailingRadius: 13))
    }
}

/// Shared by the project activity sheet, Team, and In flight.
struct ProjectWorkerRow: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let title, status: String
    let driver, model, reasoning: String?
    let running: Bool
    let started, ended: Date?
    let snoozeDetail: String?

    init(_ agent: Agent) {
        title = agent.title
        status = agent.activityStatusLabel
        driver = agent.driverKind
        model = agent.model
        reasoning = agent.reasoning.flatMap { $0.effort == nil ? nil : $0.label }
        running = agent.isExecuting && agent.attention == nil
        started = Self.date(agent.startedAt)
        ended = nil
        snoozeDetail = nil
    }

    init(_ worker: PersonaActivity.Worker) {
        title = worker.title
        status = worker.statusLabel
        driver = worker.driverKind
        model = worker.model
        reasoning = worker.reasoningLabel
        running = ["preparing", "starting", "running", "in_progress"].contains(worker.status)
            && worker.attention == nil && worker.paused != true
        started = worker.timing.map { Date(timeIntervalSince1970: $0.startMs / 1000) } ?? Self.date(worker.startedAt)
        ended = worker.timing?.endMs.map { Date(timeIntervalSince1970: $0 / 1000) }
        snoozeDetail = worker.snooze?.detail
    }

    init(_ worker: WorkerReference) {
        title = worker.title
        running = worker.status == "running"
        status = running ? "Working" : worker.status.capitalized
        driver = worker.driverKind
        model = worker.model
        reasoning = worker.reasoningLabel
        started = nil
        ended = nil
        snoozeDetail = nil
    }

    init(_ worker: PersonaActivity.SettledWorker) {
        title = worker.title
        status = worker.statusLabel
        driver = worker.driverKind
        model = worker.model
        reasoning = nil
        running = false
        started = nil
        ended = nil
        snoozeDetail = nil
    }

    private static func date(_ value: String?) -> Date? {
        guard let value else { return nil }
        return (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value))
            ?? (try? Date.ISO8601FormatStyle().parse(value))
    }

    private var modelName: String? {
        guard let model else { return nil }
        return store.composerProviders.lazy
            .filter { driver == nil || $0.driverKind == driver || $0.id == driver }
            .flatMap(\.models).first { $0.id == model }?.label ?? model
    }

    var body: some View {
        HStack(spacing: 12) {
            ProviderMark(driver: driver, size: 21).frame(width: 26)
            VStack(alignment: .leading, spacing: 5) {
                Text(title).font(.tot(.body, weight: .medium)).lineLimit(2)
                if let model = modelName {
                    Text([model, reasoning].compactMap { $0 }.joined(separator: " · "))
                        .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground).lineLimit(1)
                }
                HStack(spacing: 5) {
                    Circle().fill(running ? theme.settled : theme.mutedForeground)
                        .frame(width: 6, height: 6).accessibilityHidden(true)
                    Text(status)
                }.font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                if let snoozeDetail {
                    Text(snoozeDetail).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                }
            }
            Spacer(minLength: 4)
            if let started, let ended {
                let seconds = max(0, Int(ended.timeIntervalSince(started)))
                Text(Duration.seconds(seconds).formatted(.time(pattern: seconds >= 3600 ? .hourMinuteSecond : .minuteSecond)))
                    .accessibilityHint("Elapsed time")
                    .font(.tot(.caption)).monospacedDigit().foregroundStyle(theme.mutedForeground)
            } else if running, let started, started <= .now {
                Text(started, style: .timer)
                    .accessibilityHint("Elapsed time")
                    .font(.tot(.caption)).monospacedDigit().foregroundStyle(theme.mutedForeground)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

struct SnoozedWorkerHeading: View {
    @Environment(\.conversationTheme) private var theme

    var body: some View {
        Text("Snoozed").font(.tot(.footnote, weight: .medium))
            .foregroundStyle(theme.mutedForeground)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    func workerActionDialog(action: Binding<Agent?>) -> some View {
        modifier(WorkerActionDialog(action: action))
    }
}

private struct WorkerActionDialog: ViewModifier {
    @Environment(TotStore.self) private var store
    @Binding var action: Agent?

    func body(content: Content) -> some View {
        content
        .confirmationDialog(action?.resumable == true ? "Resume this worker?" : "Pause this worker?",
                            isPresented: Binding(get: { action != nil }, set: { if !$0 { action = nil } }), titleVisibility: .visible) {
            if let agent = action {
                Button(agent.resumable == true ? "Resume" : "Pause") {
                    action = nil
                    Task { do { try await store.control(agent) } catch { store.error = error.localizedDescription } }
                }
            }
            Button("Cancel", role: .cancel) { action = nil }
        } message: { Text("Keep this worker’s existing thread and edits. Host permissions still apply.") }
    }
}
