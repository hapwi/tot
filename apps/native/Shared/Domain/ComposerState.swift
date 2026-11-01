import Foundation
import Observation

@MainActor @Observable
final class ComposerState {
    var text: String
    var photos: [Photo]
    var reply: ComposerDraft.ReplyReference?
    var task: TaskReference?
    private(set) var pending: ComposerDraft.Submission?

    init(_ saved: ComposerDraft = ComposerDraft()) {
        text = saved.text; photos = saved.photos; reply = saved.reply; task = saved.task; pending = saved.pending
        // Older builds left the outgoing message in the editor until its receipt arrived.
        if saved.pending != nil && saved.pendingSeparated != true { clearEditor() }
    }

    var snapshot: ComposerDraft {
        ComposerDraft(text: text, photos: photos, reply: reply, task: task, pending: pending, pendingSeparated: true)
    }

    func beginSubmission(id: String) {
        guard pending == nil else { return }
        pending = .init(id: id, text: TaskReference.attach(text, task), photos: photos.map(\.id), replyTo: reply?.messageId,
                        createdAt: Date().ISO8601Format(), photoPreviews: photos)
        clearEditor()
    }

    func acceptSubmission() { pending = nil }

    private func clearEditor() { text = ""; photos = []; reply = nil; task = nil }
}
