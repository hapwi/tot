import Foundation

struct SavedPrompt: Decodable, Identifiable, Sendable {
    let id: String
    let prompt: String
    let attachments: [Attachment]
    let droppedImageNames: [String]
    struct Attachment: Decodable, Sendable {}

    var canPrepare: Bool { attachments.isEmpty && droppedImageNames.isEmpty }
    struct Stash: Decodable, Sendable { let entries: [SavedPrompt]? }
}

struct RoutineCatalog: Decodable, Sendable {
    let routines: [Routine]
    let histories: [String: [Run]]?

    struct Routine: Decodable, Identifiable, Sendable {
        let id, title, prompt, timeZone, lastRunStatus: String
        let enabled: Bool
        let nextRunAt: String?
        let lastError: String?
        let actAs: String?
        let schedule: Schedule
    }
    struct Schedule: Decodable, Sendable {
        let type: String
        let everyMs: Double?
        let timeOfDay: String?
        let weekdays: [Int]?
    }
    struct Run: Decodable, Identifiable, Sendable {
        let id, scheduledFor, status: String
        let error: String?
        let outcome: Outcome?
        struct Outcome: Decodable, Sendable { let text: String; let delivered: Bool }
    }
}
