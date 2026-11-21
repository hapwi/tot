import Foundation

struct ConversationTarget: Codable, Equatable, Sendable { let environmentId, threadId: String }

struct ComposerDraft: Codable, Sendable {
    var text = ""
    var photos: [Photo] = []
    /// The Tot response this draft replies to. Sent as `/api/message` `replyTo`; the excerpt is display-only.
    var reply: ReplyReference?
    /// The task this draft is about. Sent as the web `<tot-task-reference>` suffix of the message text.
    var task: TaskReference?
    var extraTasks: [TaskReference]?
    var contextRecords: Data?
    var pending: Submission?
    var pendingSeparated: Bool?
    var outbox: [Submission]?
    var voiceOutbox: [VoiceDelivery]?

    struct VoiceDelivery: Codable, Sendable {
        let turn: VoiceTurn
        let target: ConversationTarget
        let delegated: Bool
    }

    struct ReplyReference: Codable, Equatable, Sendable {
        let messageId: String
        let excerpt: String
        var personaID: String? = nil
        var sourceID: String? = nil
    }

    struct Submission: Codable, Sendable {
        let id: String
        /// The exact wire text, including any task reference suffix.
        let text: String
        var photos: [String]
        let replyTo: String?
        var createdAt: String? = nil
        var photoPreviews: [Photo]? = nil
        var personaID: String? = nil
        var personaText: String? = nil
        var personaReplyID: String? = nil
        var participants: [String]? = nil
        var contextRecords: Data? = nil
        var conversation: ConversationTarget? = nil
        var steerRunId: String? = nil
        var queueAfterActive: Bool? = nil
        var needsAttachment: Bool? = nil
        var editorText: String? = nil
        var editorReply: ReplyReference? = nil

        var transcriptTimestamp: String {
            guard let createdAt else { return Date().ISO8601Format() }
            // Older iPhone outboxes stored GMT to millisecond precision without the zone.
            if createdAt.utf8.count == 23, NativeTimestampParser.parse(createdAt + "Z") != nil {
                return createdAt + "Z"
            }
            return createdAt
        }

        var endpoint: String {
            guard personaID != nil else { return contextRecords == nil ? "/api/message" : "/api/message/context" }
            return photos.isEmpty ? "/api/act-as/message" : "/api/act-as/photo-message"
        }

        /// The native app has no Tot-controlled browser, so `clientBrowser: "none"` asks the host
        /// to use its background browser for pages, as it does for the web app.
        var payload: [String: Any] {
            let context = contextRecords.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] }
            if let personaID, let personaText {
                var value: [String: Any] = ["id": personaID, "messageId": id, "text": personaText, "clientBrowser": "none"]
                if let context { value["context"] = ["version": 1, "records": context] }
                if !photos.isEmpty { value["photos"] = photos }
                if let personaReplyID { value["replyTo"] = personaReplyID }
                if let participants, !participants.isEmpty { value["participants"] = participants }
                return value
            }
            var value: [String: Any] = ["id": id, "text": text, "photos": photos, "clientBrowser": "none"]
            if let context { value["context"] = ["version": 1, "records": context] }
            if let replyTo { value["replyTo"] = replyTo }
            return value
        }
    }

    static func file(for instance: String) throws -> URL {
        let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                   appropriateFor: nil, create: true).appending(path: "Drafts")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        guard UUID(uuidString: instance) != nil else { throw TotError.message("Invalid backend instance identity.") }
        return directory.appending(path: instance + ".json")
    }

    func save(for instance: String) throws {
        var file = try Self.file(for: instance)
        #if os(iOS)
        let options: Data.WritingOptions = [.atomic, .completeFileProtection]
        #else
        let options: Data.WritingOptions = [.atomic]
        #endif
        try JSONEncoder().encode(self).write(to: file, options: options)
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try file.setResourceValues(values)
    }

    static func load(for instance: String) throws -> Self {
        let file = try file(for: instance)
        guard FileManager.default.fileExists(atPath: file.path) else { return Self() }
        return try JSONDecoder().decode(Self.self, from: Data(contentsOf: file))
    }
}

/// Web `TaskReference` (`web/src/lib/task-context.ts`): what a draft says it is about. The host reads
/// the task id from the text suffix (`src/autonomous-coordination.ts` `taskReference`).
struct TaskReference: Codable, Equatable, Sendable {
    let taskId: String
    let title: String
    let projectId: String?
    let project: String
    let workIds: [String]
    let threadIds: [String]

    private static let open = "<tot-task-reference>", close = "</tot-task-reference>"

    /// Web `attachTaskReference`: the visible text, a blank line, then the reference as one JSON line.
    static func attach(_ text: String, _ reference: Self?) -> String {
        guard let reference else { return text }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let json = (try? encoder.encode(reference)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        return "\(strip(text))\n\n\(open)\(json.replacingOccurrences(of: "<", with: "\\u003c"))\(close)"
    }

    static func attach(_ text: String, _ first: Self?, _ extra: [Self]) -> String {
        guard let first, !extra.isEmpty else { return attach(text, first) }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let data = (try? encoder.encode([first] + extra.prefix(4))) ?? Data()
        let json = String(decoding: data, as: UTF8.self).replacingOccurrences(of: "<", with: "\\u003c")
        return "\(strip(text))\n\n<tot-task-references>\(json)</tot-task-references>"
    }

    static func unpack(_ text: String) -> (text: String, tasks: [Self]) {
        guard text.contains("<tot-task-reference") else { return (text, []) }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let close = "</tot-task-references>"
        if trimmed.hasSuffix(close), let start = trimmed.range(of: "<tot-task-references>", options: .backwards),
           let end = trimmed.index(trimmed.endIndex, offsetBy: -close.count, limitedBy: start.upperBound),
           let tasks = try? JSONDecoder().decode([Self].self, from: Data(trimmed[start.upperBound..<end].utf8)),
           !tasks.isEmpty, tasks.count <= 5 {
            return (String(trimmed[..<start.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines), tasks)
        }
        let value = split(text)
        return (value.text, value.reference.map { [$0] } ?? [])
    }

    /// Web `taskMessage`: the text without a trailing reference, and the reference it names.
    static func split(_ text: String) -> (text: String, reference: Self?) {
        var trimmed = Substring(text)
        while trimmed.last?.isWhitespace == true { trimmed.removeLast() }
        guard trimmed.hasSuffix(close), let start = trimmed.range(of: open, options: .backwards) else { return (text, nil) }
        let json = trimmed[start.upperBound..<trimmed.index(trimmed.endIndex, offsetBy: -close.count)]
        guard !json.isEmpty, !json.contains("<"),
              let reference = try? JSONDecoder().decode(Self.self, from: Data(json.utf8)),
              !reference.taskId.isEmpty, !reference.title.trimmingCharacters(in: .whitespaces).isEmpty
        else { return (text, nil) }
        var visible = trimmed[..<start.lowerBound]
        while visible.last?.isWhitespace == true { visible.removeLast() }
        return (String(visible), reference)
    }

    static func strip(_ text: String) -> String { unpack(text).text }

    init(taskId: String, title: String, projectId: String?, project: String, workIds: [String], threadIds: [String]) {
        self.taskId = taskId; self.title = title; self.projectId = projectId; self.project = project
        self.workIds = Array(workIds.prefix(100)); self.threadIds = Array(threadIds.prefix(100))
    }

    private enum Key: String, CodingKey { case taskId, title, projectId, project, workIds, threadIds }

    /// Lenient like web `parseTaskReference`: missing lists and project default rather than reject.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        taskId = try c.decode(String.self, forKey: .taskId)
        title = try c.decode(String.self, forKey: .title).trimmingCharacters(in: .whitespacesAndNewlines)
        projectId = try? c.decodeIfPresent(String.self, forKey: .projectId)
        project = (try? c.decodeIfPresent(String.self, forKey: .project)) ?? ""
        workIds = Array(((try? c.decodeIfPresent([String].self, forKey: .workIds)) ?? []).prefix(100))
        threadIds = Array(((try? c.decodeIfPresent([String].self, forKey: .threadIds)) ?? []).prefix(100))
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        try c.encode(taskId, forKey: .taskId)
        try c.encode(title, forKey: .title)
        try c.encode(projectId, forKey: .projectId)
        try c.encode(project, forKey: .project)
        try c.encode(workIds, forKey: .workIds)
        try c.encode(threadIds, forKey: .threadIds)
    }
}
