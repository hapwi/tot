import Foundation
import Observation

@MainActor @Observable
final class ComposerState {
    var text: String
    var photos: [Photo]
    var reply: ComposerDraft.ReplyReference?
    var task: TaskReference?
    var extraTasks: [TaskReference]
    var contextRecords: Data?
    private(set) var pending: ComposerDraft.Submission?

    init(_ saved: ComposerDraft = ComposerDraft()) {
        extraTasks = saved.extraTasks ?? []; contextRecords = saved.contextRecords
        text = saved.text; photos = saved.photos; reply = saved.reply; task = saved.task; pending = saved.pending
        // Older builds left the outgoing message in the editor until its receipt arrived.
        if saved.pending != nil && saved.pendingSeparated != true { clearEditor() }
    }

    var snapshot: ComposerDraft {
        ComposerDraft(text: text, photos: photos, reply: reply, task: task, extraTasks: extraTasks, contextRecords: contextRecords, pending: pending, pendingSeparated: true)
    }

    func beginSubmission(id: String, personaID: String? = nil, personaText: String? = nil, wireText: String? = nil) {
        guard pending == nil else { return }
        pending = .init(id: id, text: wireText ?? TaskReference.attach(text, task, extraTasks), photos: photos.map(\.id), replyTo: reply?.messageId,
                        createdAt: Date().ISO8601Format(), photoPreviews: photos, personaID: personaID, personaText: personaText,
                        personaReplyID: personaID != nil && personaID == reply?.personaID ? reply?.sourceID : nil, contextRecords: contextRecords)
        clearEditor()
    }

    func acceptSubmission() { pending = nil }

    private func clearEditor() { text = ""; photos = []; reply = nil; task = nil; extraTasks = []; contextRecords = nil }
}
