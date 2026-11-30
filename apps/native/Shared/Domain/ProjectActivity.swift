import Foundation

struct ProjectActivity: Identifiable {
    let id: String
    let projectId: String?
    let environmentId: String?
    let project: String?
    let bot: PersonaActivity?
    private(set) var agents: [Agent]

    static let activeStates: Set<String> = ["pending", "queued", "preparing", "starting", "running", "waiting"]

    static func groups(_ agents: [Agent], bots: [String: PersonaActivity] = [:], botEnvironment: String? = nil) -> [Self] {
        var order: [String] = []
        var grouped: [String: Self] = [:]
        let botThreads = Set(bots.values.flatMap { $0.threads.map(\.id) })
        var projectsByWorker: [String: Set<String>] = [:]
        if let botEnvironment, agents.contains(where: { $0.projectId == nil }) {
            for (projectId, bot) in bots {
                let workers = bot.workers.map(\.id) + bot.children(in: agents, environment: botEnvironment).map(\.threadId)
                for worker in workers { projectsByWorker[worker, default: []].insert(projectId) }
            }
        }
        for agent in agents where agent.ownedByTot == true {
            guard agent.runId != nil || agent.status == "preparing" || agent.status == "starting" else { continue }
            guard activeStates.contains(agent.status) || (agent.resumable == true && agent.stopMode != "stop") else { continue }
            let environment = agent.environmentId ?? botEnvironment
            let onBotHost = botEnvironment != nil && environment == botEnvironment
            if onBotHost && botThreads.contains(agent.threadId) { continue }
            let owners = projectsByWorker[agent.threadId]
            let projectId = agent.projectId ?? (onBotHost && owners?.count == 1 ? owners?.first : nil)
            let bot = onBotHost ? projectId.flatMap { bots[$0] } : nil
            let key = projectId.map { "project:\(environment ?? ""):\($0)" } ?? "thread:\(agent.id)"
            if grouped[key] == nil {
                order.append(key)
                grouped[key] = Self(id: key, projectId: projectId, environmentId: environment,
                                    project: agent.projectTitle ?? bot?.name, bot: bot, agents: [])
            }
            grouped[key]?.agents.append(agent)
        }
        if let botEnvironment {
            for (projectId, bot) in bots.sorted(by: { $0.key < $1.key }) where bot.isWorking || bot.needsInput || !bot.teams.isEmpty {
                let key = "project:\(botEnvironment):\(projectId)"
                if grouped[key] == nil {
                    order.append(key)
                    grouped[key] = Self(id: key, projectId: projectId, environmentId: botEnvironment,
                                        project: bot.name, bot: bot, agents: [])
                }
            }
        }
        return order.compactMap { grouped[$0] }
    }

    var needsAnswer: Bool { attention("question") }
    var needsApproval: Bool { attention("approval") }
    var active: Bool { bot?.isWorking == true || agents.contains { Self.activeStates.contains($0.status) } }
    var paused: Bool { !active && agents.contains { $0.resumable == true } }
    private func attention(_ value: String) -> Bool {
        agents.contains { $0.attention == value } || bot?.threads.contains { $0.attention == value } == true
    }
    func label(connected: Bool, coordinatorName: String? = nil) -> String {
        let sameName = project.flatMap { project in coordinatorName.map { project.caseInsensitiveCompare($0) == .orderedSame } } ?? false
        let name = sameName ? project.map { "\($0) Project" } : project
        if !connected { return name.map { "\($0) · Connection lost" } ?? "Connection lost" }
        if needsApproval { return name.map { "\($0) · Needs approval" } ?? "Needs approval" }
        if needsAnswer { return name.map { "\($0) · Needs your answer" } ?? "Needs your answer" }
        if paused { return name.map { "Paused in \($0)" } ?? "Paused" }
        if !active, bot?.teams.isEmpty == false { return name.map { "\($0) · Project workspace" } ?? "Project workspace" }
        if sameName, let name { return name }
        return project.map { "Working in \($0)" } ?? "Project work"
    }
}
