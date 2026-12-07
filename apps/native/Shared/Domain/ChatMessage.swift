import Foundation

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
    var questionAnswers: [QuestionAnswer]? = nil

    struct Recipient: Codable, Equatable, Sendable { let id, name: String }
    var pendingRecipient: Recipient? = nil

    /// Desktop appends a JSON persona note after the user's text and any task references.
    var userPresentation: (text: String, recipient: Recipient?) {
        guard role == "user", text.contains("<tot-act-as>") else { return (text, pendingRecipient) }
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
        return TaskReference.strip(personaReply?.text ?? presentationText)
    }
    var personaReply: (id: String, text: String)? {
        guard role == "assistant", let match = text.firstMatch(of: /^\s*\[\[act-as:([a-z0-9-]+)\]\]\s*/) else { return nil }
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
