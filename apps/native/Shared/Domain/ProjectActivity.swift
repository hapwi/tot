import Foundation

struct ProjectActivity: Identifiable {
    let id: String
    let projectId: String?
    let project: String?
    let agents: [Agent]

    static let activeStates: Set<String> = ["pending", "queued", "preparing", "starting", "running", "waiting"]

    static func groups(_ agents: [Agent]) -> [Self] {
        var order: [String] = []
        var grouped: [String: [Agent]] = [:]
        for agent in agents where agent.ownedByTot == true {
            guard agent.runId != nil || agent.status == "preparing" || agent.status == "starting" else { continue }
            guard activeStates.contains(agent.status) || (agent.resumable == true && agent.stopMode != "stop") else { continue }
            let key = agent.projectId.map { "project:\(agent.environmentId ?? ""):\($0)" } ?? "thread:\(agent.id)"
            if grouped[key] == nil { order.append(key) }
            grouped[key, default: []].append(agent)
        }
        return order.compactMap { key in
            guard let items = grouped[key], let first = items.first else { return nil }
            return Self(id: key, projectId: first.projectId, project: first.projectTitle, agents: items)
        }
    }

    var needsAnswer: Bool { agents.contains { $0.attention == "question" } }
    var needsApproval: Bool { agents.contains { $0.attention == "approval" } }
    var active: Bool { agents.contains { Self.activeStates.contains($0.status) } }
    var paused: Bool { !active && agents.contains { $0.resumable == true } }
    func label(connected: Bool) -> String {
        if !connected { return project.map { "\($0) · Connection lost" } ?? "Connection lost" }
        if needsApproval { return project.map { "\($0) · Needs approval" } ?? "Needs approval" }
        if needsAnswer { return project.map { "\($0) · Needs your answer" } ?? "Needs your answer" }
        if paused { return project.map { "Paused in \($0)" } ?? "Paused" }
        return project.map { "Working in \($0)" } ?? "Project work"
    }
}
