import Foundation

struct PersonaActivity: Equatable, Identifiable, Sendable {
    struct Thread: Decodable, Equatable, Identifiable, Sendable {
        let threadId: String
        let title: String?
        let working: Bool?
        let startedAt: String?
        let attention: String?
        var id: String { threadId }
        var needsInput: Bool { attention == "approval" || attention == "question" }
        var isWorking: Bool { working == true && !needsInput }
    }

    struct Worker: Decodable, Equatable, Identifiable, Sendable {
        let threadId, title, status: String
        let startedAt: String?
        var id: String { threadId }
        var isWorking: Bool { ProjectActivity.activeStates.contains(status) }
    }

    let id: String
    let name: String
    let threads: [Thread]
    var workers: [Worker] = []
    var needsInput: Bool { threads.contains(where: \.needsInput) }
    var isWorking: Bool { threads.contains(where: \.isWorking) || workers.contains(where: \.isWorking) }
    var startedAt: Date? {
        let starts = threads.filter(\.isWorking).map(\.startedAt) + workers.filter(\.isWorking).map(\.startedAt)
        return starts.compactMap { $0.flatMap(NativeTimestampParser.parse) }.min()
    }

    /// Follow the same parent links as the desktop card, within the persona's own environment.
    func children(in agents: [Agent], environment: String) -> [Agent] {
        let agents = agents.filter { $0.environmentId == environment }
        let byParent = Dictionary(grouping: agents, by: \.parentThreadId)
        var visited = Set(threads.map(\.id))
        var queue = threads.map(\.id)
        var children: [Agent] = []
        while let parent = queue.popLast() {
            for child in byParent[parent] ?? [] where visited.insert(child.threadId).inserted {
                queue.append(child.threadId)
                if ProjectActivity.activeStates.contains(child.status) || child.attention == "approval" || child.attention == "question" {
                    children.append(child)
                }
            }
        }
        return children
    }
}
