import AppIntents
import Foundation

/// Use the paired host directly. Never put a token, a prompt, or a transcript
/// in a widget, a URL, an entity identifier, or a shared defaults container.
@MainActor
private func shortcutClient() throws -> BackendClient {
    guard let record = try CredentialVault.read() else {
        throw TotError.message("Open Tot and pair with a host first.")
    }
    return BackendClient(record: record)
}

private struct ShortcutCatalog: Decodable, Sendable {
    struct Recipient: Decodable, Sendable {
        let id, name: String
        let threads: [PersonaActivity.Thread]?
        let working: Bool?
        let attention: String?
    }
    struct Worker: Decodable, Sendable { let threadId: String }
    struct Unfinished: Decodable, Sendable { let id: String }
    let projectBots: [Recipient]?
    let personas: [Recipient]
    let activityWorkers: [Worker]?
    let activityWorkersCurrent: Bool?
    let unfinishedWork: [Unfinished]?
    let workPlan: PhoneWorkPlan?

    var summary: String {
        var active = Set<String>()
        var waiting = Set<String>()
        for row in personas + (projectBots ?? []) {
            let threads = row.threads ?? []
            if row.attention == "approval" || row.attention == "question" || threads.contains(where: \.needsInput) {
                waiting.insert(row.name)
            }
            for thread in threads where thread.isInFlight { active.insert(thread.id) }
            if threads.isEmpty && row.working == true { active.insert(row.id) }
        }
        if activityWorkersCurrent != false { active.formUnion((activityWorkers ?? []).map(\.threadId)) }
        var parts = [active.count == 1 ? "One thread in flight." : "\(active.count) threads in flight."]
        if !waiting.isEmpty { parts.append("Waiting for you in " + waiting.sorted().prefix(5).joined(separator: ", ") + ".") }
        var items = unfinishedWork ?? []
        if let plan = workPlan, plan.hasOpenSteps {
            let ids = Set(plan.items.map { "ordered:" + $0.id })
            items.removeAll { ids.contains($0.id) }
            let verified = plan.items.filter { $0.state == "done" }.count
            parts.append("Work plan has \(verified) of \(plan.items.count) steps verified.")
            if let step = plan.items.first(where: { ["approval", "incomplete", "blocked", "review"].contains($0.state) }) {
                parts.append("\(step.title) · \(step.status).")
            }
        }
        if !items.isEmpty {
            parts.append(items.count == 1 ? "One unfinished request." : "\(items.count) unfinished requests.")
        }
        if activityWorkersCurrent == false { parts.append("Worker status is unavailable.") }
        return parts.joined(separator: " ")
    }
}

struct TotWorkStatusIntent: AppIntent {
    static let title: LocalizedStringResource = "Check work in progress"
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @MainActor func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let api = try shortcutClient()
        let catalog: ShortcutCatalog = try await api.projectCatalog("inFlight=1", settledWorkers: .none)
        let summary = catalog.summary
        return .result(value: summary, dialog: "\(summary)")
    }
}

struct TotChatDestination: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Tot conversation"
    static let defaultQuery = TotChatQuery()
    let id: String
    let title: String
    let recipient: String?
    var displayRepresentation: DisplayRepresentation { .init(title: "\(title)") }
}

struct TotChatQuery: EntityQuery {
    @MainActor func suggestedEntities() async throws -> [TotChatDestination] {
        let api = try shortcutClient()
        guard api.record.canChat else { return [] }
        let instance = api.record.instanceId
        let catalog: ShortcutCatalog = try await api.projectCatalog("inFlight=1", settledWorkers: .none)
        let main = TotChatDestination(id: instance + "/main", title: "Tot", recipient: nil)
        return [main] + (catalog.projectBots ?? []).map {
            TotChatDestination(id: instance + "/project/" + $0.id, title: $0.name, recipient: $0.id)
        }
    }

    func entities(for identifiers: [String]) async throws -> [TotChatDestination] {
        try await suggestedEntities().filter { identifiers.contains($0.id) }
    }
}

struct MessageTotIntent: AppIntent {
    static let title: LocalizedStringResource = "Message Tot or a project"
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
    @Parameter(title: "Conversation") var conversation: TotChatDestination
    @Parameter(title: "Message", inputOptions: String.IntentInputOptions(multiline: true)) var message: String

    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
        let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf16.count <= 20_000 else { throw TotError.message("Enter up to 20,000 characters.") }
        let target = conversation
        try await requestConfirmation(result: .result(dialog: "Send to \(target.title)?\n\(text)"))
        let api = try shortcutClient()
        guard api.record.canChat, target.id.hasPrefix(api.record.instanceId + "/"),
              let current = try await TotChatQuery().entities(for: [target.id]).first,
              current.title == target.title, current.recipient == target.recipient else {
            throw TotError.message("The conversation changed. Select it again.")
        }
        let request = UUID().uuidString
        if let project = current.recipient {
            try await api.post("/api/project-chat/message", ["id": project, "messageId": request,
                                                              "text": text, "clientBrowser": "none"])
        } else {
            try await api.post("/api/message", ["id": request, "text": text, "clientBrowser": "none"])
        }
        return .result(dialog: "Sent to \(current.title).")
    }
}

struct TotSavedRoutine: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Saved routine"
    static let defaultQuery = TotRoutineQuery()
    let id: String
    let title: String
    let routineID: String
    let version: String
    var displayRepresentation: DisplayRepresentation { .init(title: "\(title)") }
}

struct TotRoutineQuery: EntityQuery {
    private struct Catalog: Decodable, Sendable {
        struct Routine: Decodable, Sendable {
            struct Schedule: Decodable, Sendable { let type: String }
            let id, title: String
            let runVersion: String?
            let schedule: Schedule
        }
        let owner: String
        let routines: [Routine]
    }

    @MainActor func suggestedEntities() async throws -> [TotSavedRoutine] {
        let api = try shortcutClient()
        guard api.record.fullControl else { return [] }
        let catalog: Catalog = try await api.get("/api/routines")
        guard catalog.owner == "tot" else { return [] }
        return catalog.routines.compactMap { routine in
            guard routine.schedule.type != "event", let version = routine.runVersion else { return nil }
            return TotSavedRoutine(id: api.record.instanceId + "/" + routine.id,
                                  title: routine.title, routineID: routine.id, version: version)
        }
    }

    func entities(for identifiers: [String]) async throws -> [TotSavedRoutine] {
        try await suggestedEntities().filter { identifiers.contains($0.id) }
    }
}

struct RunTotRoutineIntent: AppIntent {
    static let title: LocalizedStringResource = "Run saved routine"
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
    @Parameter(title: "Routine") var routine: TotSavedRoutine

    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
        let target = routine
        try await requestConfirmation(result: .result(dialog: "Run \(target.title) once and keep its current schedule?"))
        let api = try shortcutClient()
        guard api.record.fullControl, target.id == api.record.instanceId + "/" + target.routineID else {
            throw TotError.message("Choose a routine on the paired host with full control.")
        }
        struct Receipt: Decodable, Sendable { let lastRunStatus: String; let lastRunError: String? }
        let result: Receipt = try await api.postResult("/api/routines", ["action": "run", "id": target.routineID,
            "runVersion": target.version, "clientRequestId": UUID().uuidString])
        if result.lastRunStatus == "failed" { throw TotError.message(result.lastRunError ?? "The routine failed to start.") }
        return .result(dialog: "Requested one run of \(target.title).")
    }
}

struct TotShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: TotWorkStatusIntent(), phrases: ["Check work in \(.applicationName)"],
                    shortTitle: "Check work", systemImageName: "list.bullet.clipboard")
        AppShortcut(intent: MessageTotIntent(), phrases: ["Send a message in \(.applicationName)"],
                    shortTitle: "Send a message", systemImageName: "bubble.left")
        AppShortcut(intent: RunTotRoutineIntent(), phrases: ["Run a routine in \(.applicationName)"],
                    shortTitle: "Run a routine", systemImageName: "calendar.badge.clock")
    }
}
