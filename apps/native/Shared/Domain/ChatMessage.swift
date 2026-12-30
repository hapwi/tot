import Foundation

/// Verified sender attribution emitted by the Tot host (`src/chat/thread-sender.ts`),
/// with a lossy fallback for unrecognized kinds so forward-compatible payloads still decode.
enum MessageSenderIdentity: Equatable, Hashable, Sendable, Codable {
    case main(name: String)
    case worker(name: String)
    case projectBot(id: String, name: String)
    case persona(id: String, name: String)
    case unknown

    private enum CodingKeys: String, CodingKey { case kind, name, id }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = (try? container.decode(String.self, forKey: .kind)) ?? ""
        let rawName = (try? container.decode(String.self, forKey: .name))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let rawID = (try? container.decode(String.self, forKey: .id))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        switch kind {
        case "main" where !rawName.isEmpty: self = .main(name: rawName)
        case "worker" where !rawName.isEmpty: self = .worker(name: rawName)
        case "projectBot" where !rawName.isEmpty && !rawID.isEmpty: self = .projectBot(id: rawID, name: rawName)
        case "persona" where !rawName.isEmpty && !rawID.isEmpty: self = .persona(id: rawID, name: rawName)
        default: self = .unknown
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .main(let name):
            try container.encode("main", forKey: .kind)
            try container.encode(name, forKey: .name)
        case .worker(let name):
            try container.encode("worker", forKey: .kind)
            try container.encode(name, forKey: .name)
        case .projectBot(let id, let name):
            try container.encode("projectBot", forKey: .kind)
            try container.encode(id, forKey: .id)
            try container.encode(name, forKey: .name)
        case .persona(let id, let name):
            try container.encode("persona", forKey: .kind)
            try container.encode(id, forKey: .id)
            try container.encode(name, forKey: .name)
        case .unknown:
            try container.encode("unknown", forKey: .kind)
        }
    }

    var name: String? {
        let value: String
        switch self {
        case .main(let name), .worker(let name), .projectBot(_, let name), .persona(_, let name):
            value = name
        case .unknown:
            return nil
        }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    var roleLabel: String? {
        switch self {
        case .main: "Main"
        case .projectBot: "Project bot"
        case .persona: "Persona"
        case .worker, .unknown: nil
        }
    }

    static func stripRelayPrefix(_ text: String) -> String {
        let prefix = "[T3 Code: the agent in T3 thread \""
        let suffix = "\" sent this message, not the user.]"
        guard text.hasPrefix(prefix) else { return text }
        let afterPrefix = text.dropFirst(prefix.count)
        guard let end = afterPrefix.range(of: suffix) else { return text }
        let id = afterPrefix[..<end.lowerBound]
        guard !id.isEmpty, !id.contains("\""), !id.contains("\n") else { return text }
        return String(afterPrefix[end.upperBound...].drop(while: \.isWhitespace))
    }

    static func sanitizedWorkerTitle(_ title: String?) -> String? {
        guard let firstLine = title?.split(whereSeparator: { $0 == "\n" || $0 == "\r" }).first else { return nil }
        let trimmed = firstLine.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              trimmed.range(of: #"^(?:Act as the |You are )"#, options: [.regularExpression, .caseInsensitive]) == nil else {
            return nil
        }
        return String(trimmed.prefix(120))
    }
}

/// Verified sender display metadata with explicit privacy-safe fallback for unverified senders.
struct ResolvedMessageSender: Equatable, Hashable, Sendable {
    enum Avatar: Equatable, Hashable, Sendable {
        case main
        case projectBot(id: String, projectId: String?, name: String)
        case persona(id: String, name: String)
        case worker(projectId: String?, name: String)
        case unknown
    }

    static let unknown = Self(name: "Unknown agent", roleLabel: nil, avatar: .unknown)

    let name: String
    let roleLabel: String?
    let avatar: Avatar

    var accessibilityLabel: String {
        roleLabel.map { "Message from \(name) · \($0)" } ?? "Message from \(name)"
    }

    static func from(
        identity: MessageSenderIdentity?,
        projectId: String? = nil,
        projectIdForBot: (String) -> String? = { _ in nil }
    ) -> Self? {
        guard let identity else { return nil }
        switch identity {
        case .main(let name):
            let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : Self(name: trimmed, roleLabel: "Main", avatar: .main)
        case .projectBot(let id, let name):
            let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : Self(name: trimmed, roleLabel: "Project bot",
                                                avatar: .projectBot(id: id, projectId: projectIdForBot(id), name: trimmed))
        case .persona(let id, let name):
            let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : Self(name: trimmed, roleLabel: "Persona",
                                                avatar: .persona(id: id, name: trimmed))
        case .worker(let name):
            let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : Self(name: trimmed, roleLabel: nil,
                                                avatar: .worker(projectId: projectId, name: trimmed))
        case .unknown:
            return nil
        }
    }
}

/// Horizontal placement for `user_message` rows across user-writable chats and read-only worker threads.
enum MessageAlignment: Equatable, Sendable {
    case leading
    case trailing

    static func forUserMessage(isAgentMessage: Bool, isUserWritableThread: Bool) -> Self {
        if isUserWritableThread {
            return isAgentMessage ? .leading : .trailing
        }
        return .trailing
    }
}

struct QuestionAnswer: Codable, Equatable, Sendable {
    let question, answer: String
}

struct ChatMessage: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let role: String
    var text: String
    let work_id: String?
    let run_id: String?
    let created_at: String
    var position: Int? = nil
    struct Artifact: Codable, Equatable, Identifiable, Sendable {
        let id, title: String
        var itemId: String? = nil
        var height: Double? = nil
        var heights: [[Double]]? = nil

        var visual: HTMLVisualReference {
            HTMLVisualReference(attachmentId: id, title: title, height: height ?? 480, heights: heights)
        }
    }
    struct WorkerDetail: Codable, Equatable, Identifiable, Sendable {
        let title, threadId, runId, environmentId, status, text: String
        let truncated: Bool
        var id: String { runId }
    }
    struct ProjectHandoff: Codable, Equatable, Sendable {
        let id, name, threadId: String
        let request, reply: String?
    }
    var projectHandoffs: [ProjectHandoff]? = nil
    var workerDetails: [WorkerDetail]? = nil
    var artifacts: [Artifact]? = nil
    var streaming: Bool?
    var photos: [Photo]?
    /// The Tot response a user message replied to (`/api/state` from `message-reply`).
    var reply_to_message_id: String? = nil
    /// Local, immediately displayed receipt; replaced by the host row with the same ID.
    var localEcho: Bool? = nil
    /// A user-facing tool result occupies its own row in the native turn order.
    var visual: ConversationVisual? = nil
    var personaSetup: PersonaSetup? = nil
    var createdBy: String? = nil
    var senderIdentity: MessageSenderIdentity? = nil
    var senderLabel: String? = nil
    var senderThreadId: String? = nil
    var questionAnswers: [QuestionAnswer]? = nil

    struct Recipient: Codable, Equatable, Sendable { let id, name: String }
    var pendingRecipient: Recipient? = nil

    var isAgentMessage: Bool {
        if role == "agent" { return true }
        guard role == "user" else { return false }
        if createdBy == "agent" { return true }
        if senderIdentity != nil { return true }
        if let label = senderLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty { return true }
        if let id = senderThreadId?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty { return true }
        return false
    }

    func resolvedMainSender(
        mainThreadId: String?,
        mainName: String,
        personaByThread: (String) -> (id: String, name: String)?,
        projectBotByThread: (String) -> (id: String, projectId: String, name: String)?,
        workerByThread: (String) -> (projectId: String?, title: String?)?,
        projectIdForBot: (String) -> String?
    ) -> ResolvedMessageSender {
        if let verified = ResolvedMessageSender.from(identity: senderIdentity, projectIdForBot: projectIdForBot) {
            return verified
        }
        if let id = senderThreadId?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty {
            if let mainThreadId, id == mainThreadId {
                return ResolvedMessageSender(name: mainName, roleLabel: "Main", avatar: .main)
            }
            if let persona = personaByThread(id) {
                return ResolvedMessageSender(name: persona.name, roleLabel: "Persona",
                                             avatar: .persona(id: persona.id, name: persona.name))
            }
            if let bot = projectBotByThread(id) {
                return ResolvedMessageSender(name: bot.name, roleLabel: "Project bot",
                                             avatar: .projectBot(id: bot.id, projectId: bot.projectId, name: bot.name))
            }
            if let worker = workerByThread(id),
               let title = MessageSenderIdentity.sanitizedWorkerTitle(worker.title) {
                return ResolvedMessageSender(name: title, roleLabel: nil,
                                             avatar: .worker(projectId: worker.projectId, name: title))
            }
        }
        if let label = senderLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
            return ResolvedMessageSender(name: label, roleLabel: nil, avatar: .unknown)
        }
        return .unknown
    }

    /// Desktop appends a JSON persona note after the user's text and any task references.
    var userPresentation: (text: String, recipient: Recipient?) {
        guard role == "user", !isAgentMessage, text.contains("<tot-act-as>") else { return (text, pendingRecipient) }
        var body = text[...]
        while body.last?.isWhitespace == true { body.removeLast() }
        let closing = "</tot-act-as>"
        guard body.hasSuffix(closing),
              let start = body.range(of: "\n\n<tot-act-as>", options: .backwards),
              let end = body.index(body.endIndex, offsetBy: -closing.count, limitedBy: start.upperBound),
              let note = (try? JSONSerialization.jsonObject(with: Data(body[start.upperBound..<end].utf8))) as? [String: Any],
              note["available"] is [[String: Any]] || note["create"] as? Bool == true || note["invoke"] is String else { return (text, pendingRecipient) }
        let recipient = (note["invoke"] as? String).map { Recipient(id: $0, name: note["name"] as? String ?? $0) }
        return (String(body[..<start.lowerBound]), recipient)
    }

    var presentationText: String { userPresentation.text }

    /// The text without a trailing task reference, as the web timeline shows it.
    var visibleText: String {
        if role == "assistant", text.hasPrefix("**Proof** · "),
           sourceID.range(of: #"^tot-proof:[a-f0-9]{40}$"#, options: .regularExpression) != nil {
            return ""
        }
        let body = isAgentMessage ? MessageSenderIdentity.stripRelayPrefix(text) : (personaReply?.text ?? presentationText)
        return TaskReference.strip(body)
    }
    var personaReply: (id: String, text: String)? {
        guard role == "assistant", let first = text.first, first == "[" || first.isWhitespace,
              let match = text.firstMatch(of: /^\s*\[\[act-as:([a-z0-9-]+)\]\]\s*/) else { return nil }
        return (String(match.1), String(text[match.range.upperBound...]))
    }
    var taskReferences: [TaskReference] { TaskReference.unpack(presentationText).tasks }
    var taskReference: TaskReference? { taskReferences.first }

    var sourceID: String {
        id.hasPrefix("tot-chat-message:") ? String(id.split(separator: ":", maxSplits: 2).last ?? Substring(id)) : id
    }

    func hasUserContent(from echo: ChatMessage) -> Bool {
        let expected = echo.photos ?? []
        let received = photos ?? []
        let expectedFiles = expected.count(where: \.isFile)
        let receivedFiles = received.count(where: \.isFile)
        return (echo.presentationText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                !presentationText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) &&
            receivedFiles >= expectedFiles && received.count - receivedFiles >= expected.count - expectedFiles
    }

    mutating func preserveUserContent(from previous: ChatMessage) {
        questionAnswers = questionAnswers ?? previous.questionAnswers
        if presentationText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            text = previous.text
        }
        let prior = previous.photos ?? []
        let fresh = photos ?? []
        if !prior.isEmpty {
            let images = fresh.filter { !$0.isFile }
            let previousImages = prior.filter { !$0.isFile }
            let files = fresh.filter(\.isFile)
            let previousFiles = prior.filter(\.isFile)
            if images.count < previousImages.count || files.count < previousFiles.count {
                photos = (images.count < previousImages.count ? previousImages : images) +
                    (files.count < previousFiles.count ? previousFiles : files)
            }
        }
    }

    /// A message that is only a task reference shows nothing, as on the web.
    var hasContent: Bool {
        visual != nil || personaSetup != nil || !visibleText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || photos?.isEmpty == false || artifacts?.isEmpty == false || !taskReferences.isEmpty
    }
}

/// Same host image references used by the transcript and by reply thumbnails.
struct ChatImageLink {
    let path: String
    let label: String

    func photo(messageId: String) -> Photo {
        Photo(id: messageId + ":" + path, type: "image", name: URL(fileURLWithPath: path).lastPathComponent,
              mimeType: "image", sizeBytes: 0, url: path)
    }

    static func links(in line: Substring, includeMarkdownImages: Bool = false) -> [Self] {
        line.matches(of: /`[^`]*`|(!?)\[([^\]\n]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))\s*\)/).compactMap { match in
            guard let marker = match.1, includeMarkdownImages || marker.isEmpty,
                  let target = match.3 ?? match.4, let path = path(String(target)) else { return nil }
            return Self(path: path, label: match.2.map(String.init) ?? "")
        }
    }

    static func first(in text: String) -> Self? {
        var fence: Character?
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.drop(while: \.isWhitespace)
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                if fence == trimmed.first { fence = nil }
                else if fence == nil { fence = trimmed.first }
                continue
            }
            if fence == nil, let image = links(in: line, includeMarkdownImages: true).first { return image }
        }
        return nil
    }

    private static func path(_ link: String) -> String? {
        let file: String
        if link.hasPrefix("file:") {
            guard let url = URL(string: link), url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost" else { return nil }
            file = url.path
        } else {
            guard !link.hasPrefix("//"), !link.hasPrefix("#"), !link.hasPrefix("?"),
                  link.range(of: #"^[a-z][a-z0-9+.-]*:"#, options: .caseInsensitive.union(.regularExpression)) == nil,
                  let path = link.removingPercentEncoding else { return nil }
            file = path
        }
        guard !file.isEmpty, !file.unicodeScalars.contains(where: { $0.value < 32 }),
              ["png", "jpg", "jpeg", "webp", "gif", "avif"].contains((file as NSString).pathExtension.lowercased()) else { return nil }
        return file
    }

}

extension ChatMessage {
    var replyImage: (photo: Photo, linked: Bool)? {
        if let photo = photos?.first(where: { $0.type == "image" || $0.mimeType.hasPrefix("image/") }) {
            return (photo, false)
        }
        return ChatImageLink.first(in: visibleText).map { ($0.photo(messageId: id), true) }
    }

    var replyExcerpt: String { Self.replyExcerpt(visibleText, hasImage: replyImage != nil) }

    static func replyExcerpt(_ source: String, hasImage: Bool = false) -> String {
        let plain = (try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            .map { String($0.characters) } ?? source
        let excerpt = plain.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let label = ChatImageLink.first(in: source)?.label ?? ""
        if hasImage, excerpt.isEmpty || excerpt == "\u{FFFC}" { return label.isEmpty ? "Image" : label }
        return String(excerpt.prefix(240))
    }
}

/// User bubbles keep Foundation's inline Markdown and reuse it on return visits to history.
@MainActor final class UserMessageTextCache {
    final class Entry {
        let source: String
        let attributed: AttributedString
        let references: [TaskReference]
        let collapsible: Bool

        init(_ raw: String) {
            (source, references) = TaskReference.unpack(raw)
            collapsible = source.count > 1200 || source.split(separator: "\n", maxSplits: 12, omittingEmptySubsequences: false).count > 12
            attributed = (try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(source)
        }
    }

    private let cache = NSCache<NSString, Entry>()
    init() { cache.countLimit = 256; cache.totalCostLimit = 2 * 1024 * 1024 }

    /// Foundation loads its Markdown parser on first use; pay that before the first send renders.
    static func prewarm() {
        _ = try? AttributedString(markdown: "*a*", options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
    }

    func content(for raw: String) -> Entry {
        let key = raw as NSString
        if let cached = cache.object(forKey: key) { return cached }
        let entry = Entry(raw)
        cache.setObject(entry, forKey: key, cost: max(1, raw.utf8.count))
        return entry
    }

    func clear() { cache.removeAllObjects() }
}

/// Measurements belong to the paired session and are invalid when text, width or type size changes.
final class ReplyLayoutCache {
    private static let markup = CharacterSet(charactersIn: "#*_-+=>[]()<`~|\\&\t")

    /// The growing last paragraph can end in a newline before the next chunk arrives.
    /// Keep that intermediate state on the same path as the surrounding prose.
    static func proseParagraphs(_ text: String) -> [Substring]? {
        guard text.rangeOfCharacter(from: markup) == nil else { return nil }
        var prose = text[...]
        while prose.last == "\n" { prose.removeLast() }
        let parts = prose.split(separator: "\n\n", omittingEmptySubsequences: false)
        guard parts.allSatisfy({ !$0.isEmpty && !$0.contains("\n") && !$0.hasPrefix(" ") &&
            $0.range(of: #"^\d{1,9}\.\s"#, options: .regularExpression) == nil
        }) else { return nil }
        return parts
    }

    final class Entry {
        let paragraphs: [Substring]?
        var width: CGFloat = 0
        var lineHeight: CGFloat = 0
        var compact = false
        var height: CGFloat = 0

        init(_ text: String? = nil) {
            paragraphs = text.flatMap(ReplyLayoutCache.proseParagraphs)
        }
    }

    private let entries = NSCache<NSString, Entry>()
    init() { entries.countLimit = 160; entries.totalCostLimit = 2 * 1024 * 1024 }

    func entry(for text: String) -> Entry {
        let key = text as NSString
        if let entry = entries.object(forKey: key) { return entry }
        let entry = Entry(text)
        entries.setObject(entry, forKey: key, cost: text.utf8.count)
        return entry
    }

    func clear() { entries.removeAllObjects() }
}
