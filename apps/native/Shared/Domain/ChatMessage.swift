import Foundation

struct ChatMessage: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let role: String
    var text: String
    let work_id: String?
    let run_id: String?
    let created_at: String
    struct Artifact: Codable, Equatable, Identifiable, Sendable {
        let id, title: String
        var itemId: String? = nil
        var height: Double? = nil
        var heights: [[Double]]? = nil

        var visual: HTMLVisualReference {
            HTMLVisualReference(attachmentId: id, title: title, height: height ?? 480, heights: heights)
        }
    }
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

    /// A message that is only a task reference shows nothing, as on the web.
    var hasContent: Bool {
        visual != nil || personaSetup != nil || !visibleText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || photos?.isEmpty == false || artifacts?.isEmpty == false || !taskReferences.isEmpty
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
