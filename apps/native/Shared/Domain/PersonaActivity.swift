import Foundation

struct PersonaActivity: Equatable, Identifiable, Sendable {
    struct Thread: Decodable, Equatable, Identifiable, Sendable {
        let threadId: String
        let title: String?
        let working: Bool?
        let attention: String?
        var latestReplyId: String? = nil
        var unread: Bool? = nil
        var waitingForWorkers: Bool? = nil
        var executing: Bool? = nil
        var starting: Bool? = nil
        var queued: Bool? = nil
        struct Group: Decodable, Equatable, Sendable { let id, name: String }
        var group: Group? = nil
        var id: String { threadId }
        var needsInput: Bool { attention == "approval" || attention == "question" }
        var isWorking: Bool { working == true && !needsInput }
        var isInFlight: Bool { isWorking || needsInput || starting == true || queued == true || waitingForWorkers == true }
        var statusLabel: String {
            if attention == "approval" { return "Approval needed" }
            if attention == "question" { return "Needs your response" }
            if isWorking { return "Working" }
            if queued == true { return "Queued" }
            if starting == true { return "Starting" }
            return waitingForWorkers == true ? "Waiting for workers" : "Idle"
        }

        func reference(title: String, environment: String) -> WorkerReference {
            let status = isWorking ? "running" : queued == true ? "queued" : starting == true ? "starting" : isInFlight ? "waiting" : "idle"
            return WorkerReference(threadId: id, environmentId: environment, title: title, status: status)
        }
    }

    struct Worker: Decodable, Equatable, Identifiable, Sendable {
        struct Snooze: Decodable, Equatable, Sendable {
            let kind: String
            let until, resetAt: String?
            let autoResume: Bool?

            var detail: String {
                func parse(_ value: String?) -> Date? {
                    guard let value else { return nil }
                    return (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value))
                        ?? (try? Date.ISO8601FormatStyle().parse(value))
                }
                let snoozedUntil = parse(until)
                if kind == "checkout" { return "Waiting for checkout" }
                if kind == "qa" { return "Waiting for QA simulator and build cache" }
                if kind == "manual" {
                    return snoozedUntil.map { "Until \($0.formatted(date: .abbreviated, time: .shortened))" } ?? "Snoozed"
                }
                guard let reset = parse(resetAt) else { return "Provider limit · reset unknown" }
                if autoResume == true {
                    let retry = max(reset, snoozedUntil ?? reset)
                    return retry <= .now ? "Provider limit · retry pending"
                        : "Provider limit · retry scheduled for \(retry.formatted(date: .abbreviated, time: .shortened))"
                }
                return "Provider limit · reset \(reset.formatted(date: .abbreviated, time: .shortened)), no automatic retry"
            }
        }
        struct Timing: Decodable, Equatable, Sendable {
            let startMs: Double
            let endMs: Double?
        }
        let threadId, title, status: String
        let driverKind, model, reasoningLabel, startedAt, attention: String?
        let paused: Bool?
        let timing: Timing?
        var snooze: Snooze? = nil
        var preview: String? = nil
        var statusLabel: String {
            if attention == "approval" { return "Needs approval" }
            if attention == "question" { return "Needs your answer" }
            if paused == true { return "Paused" }
            if snooze != nil { return "Snoozed" }
            return status.capitalized
        }
        var id: String { threadId }
        var isWorking: Bool { ProjectActivity.activeStates.contains(status) }
        var isInFlight: Bool { isWorking || status == "in_progress" || paused == true || snooze != nil || attention == "question" || attention == "approval" }
        func reference(environment: String, project: String?) -> WorkerReference {
            WorkerReference(threadId: threadId, environmentId: environment, title: title, status: status,
                            driverKind: driverKind, model: model, reasoningLabel: reasoningLabel,
                            projectTitle: project, expectsQuestion: attention == "question")
        }
    }

    struct SettledWorker: Decodable, Identifiable, Sendable {
        let threadId, title: String
        let model, driverKind, status: String?
        var id: String { threadId }
        var statusLabel: String {
            switch status {
            case "completed": "Finished"
            case "failed": "Failed"
            case "usage-limit": "Usage limit"
            case "interrupted": "Interrupted"
            case "cancelled": "Cancelled"
            case "rolled_back": "Rolled back"
            case "idle": "Idle"
            default: "Settled"
            }
        }

        func reference(environment: String, project: String?) -> WorkerReference {
            WorkerReference(threadId: threadId, environmentId: environment, title: title, status: status ?? "",
                            driverKind: driverKind, model: model, projectTitle: project)
        }
    }

    let id: String
    let name: String
    let mainProjectThreadId: String?
    let threads: [Thread]
    struct Team: Decodable, Equatable, Identifiable, Sendable {
        struct Assignment: Decodable, Equatable, Identifiable, Sendable {
            struct File: Decodable, Equatable, Sendable { let path: String }
            let id, title, status: String
            let provider, threadId: String?
            let files: [File]
            var statusLabel: String {
                switch status {
                case "ready": "Ready for review"
                case "editing": "In progress"
                case "applying": "Integrating"
                default: status.capitalized
                }
            }
        }
        let owner, title: String
        let assignments: [Assignment]
        var id: String { owner }
    }
    struct LinkedIssue: Decodable, Equatable, Identifiable, Sendable {
        let host, repository, title, state: String
        let number: Int
        var id: String { "\(host)/\(repository)#\(number)" }

        var destination: URL? {
            let parts = repository.split(separator: "/", omittingEmptySubsequences: false)
            guard number > 0, parts.count == 2, parts.allSatisfy({ part in
                !part.isEmpty && part != "." && part != ".." &&
                    part.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "-_.".contains($0)) }
            }) else { return nil }
            let origin: String
            switch host {
            case "github.com": origin = "https://github.com/"
            case "source.tanstack.com": origin = "https://source.tanstack.com/@"
            default: return nil
            }
            return URL(string: "\(origin)\(repository)/issues/\(number)")
        }
    }

    var workers: [Worker] = []
    var teams: [Team] = []
    var issueLinks: [String: [LinkedIssue]] = [:]
    var pinned = false
    var lastActivityAtMs: UInt64 = 0
    var mainProjectThread: Thread? { threads.first { $0.id == mainProjectThreadId } }
    var visibleThreads: [Thread] {
        let active = threads.filter { $0.id != mainProjectThreadId && $0.isInFlight }
        guard let mainProjectThread else { return active }
        return [mainProjectThread] + active
    }
    var needsInput: Bool { threads.contains(where: \.needsInput) }
    var isWorking: Bool {
        threads.contains { $0.isWorking || $0.waitingForWorkers == true } || workers.contains(where: \.isWorking)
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
