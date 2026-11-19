import Foundation

struct ChatMessage: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let role: String
    var text: String
    let work_id: String?
    let run_id: String?
    let created_at: String
    struct Artifact: Codable, Equatable, Identifiable, Sendable { let id, title: String }
    var artifacts: [Artifact]? = nil
    var streaming: Bool?
    var photos: [Photo]?
    /// The Tot response a user message replied to (`/api/state` from `message-reply`).
    var reply_to_message_id: String? = nil
    /// Local, immediately displayed receipt; replaced by the host row with the same ID.
    var localEcho: Bool? = nil

    /// The text without a trailing task reference, as the web timeline shows it.
    var visibleText: String { TaskReference.strip(personaReply?.text ?? text) }
    var personaReply: (id: String, text: String)? {
        guard role == "assistant", let match = text.firstMatch(of: /^\s*\[\[act-as:([a-z0-9-]+)\]\]\s*/) else { return nil }
        return (String(match.1), String(text[match.range.upperBound...]))
    }
    var taskReferences: [TaskReference] { TaskReference.unpack(text).tasks }
    var taskReference: TaskReference? { taskReferences.first }

    var sourceID: String {
        id.hasPrefix("tot-chat-message:") ? String(id.split(separator: ":", maxSplits: 2).last ?? Substring(id)) : id
    }

    /// A message that is only a task reference shows nothing, as on the web.
    var hasContent: Bool {
        !visibleText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || photos?.isEmpty == false || artifacts?.isEmpty == false || !taskReferences.isEmpty
    }
}
