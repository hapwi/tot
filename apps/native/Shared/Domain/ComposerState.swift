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

    private(set) var outbox: [ComposerDraft.Submission]
    var voiceOutbox: [ComposerDraft.VoiceDelivery]

    init(_ saved: ComposerDraft = ComposerDraft()) {
        outbox = saved.outbox ?? []
        voiceOutbox = saved.voiceOutbox ?? []
        extraTasks = saved.extraTasks ?? []; contextRecords = saved.contextRecords
        text = saved.text; photos = saved.photos; reply = saved.reply; task = saved.task; pending = saved.pending
        // Older builds left the outgoing message in the editor until its receipt arrived.
        if saved.pending != nil && saved.pendingSeparated != true { clearEditor() }
    }

    var snapshot: ComposerDraft {
        ComposerDraft(text: text, photos: photos, reply: reply, task: task, extraTasks: extraTasks, contextRecords: contextRecords, pending: pending, pendingSeparated: true, outbox: outbox, voiceOutbox: voiceOutbox.isEmpty ? nil : voiceOutbox)
    }

    func beginSubmission(id: String, personaID: String? = nil, personaText: String? = nil, wireText: String? = nil,
                         conversation: ConversationTarget? = nil, steerRunId: String? = nil, participants: [String]? = nil) {
        guard pending == nil else { return }
        pending = .init(id: id, text: wireText ?? TaskReference.attach(text, task, extraTasks), photos: photos.map(\.id), replyTo: reply?.messageId,
                        createdAt: Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(.now), photoPreviews: photos, personaID: personaID, personaText: personaText,
                        personaReplyID: personaID != nil && personaID == reply?.personaID ? reply?.sourceID : nil, participants: participants, contextRecords: contextRecords, conversation: conversation, steerRunId: steerRunId, editorText: text, editorReply: reply)
        clearEditor()
    }

    /// Voice uses the same outbox without consuming the text, attachments or reply in the editor.
    func stageVoiceMessage(_ text: String, id: UUID, conversation: ConversationTarget?) -> ComposerDraft.Submission? {
        guard pending == nil else { return nil }
        let submission = ComposerDraft.Submission(id: id.uuidString, text: text, photos: [], replyTo: nil,
            createdAt: Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(.now),
            conversation: conversation, queueAfterActive: true, editorText: text)
        pending = submission
        return submission
    }

    func acceptSubmission() { pending = nil }

    func parkSubmission(needsAttachment: Bool = false) {
        guard var message = pending else { return }
        message.needsAttachment = needsAttachment
        forget([message.id])
        outbox.append(message)
        pending = nil
    }

    func resumeSubmission(_ id: String) {
        guard pending == nil, let message = outbox.first(where: { $0.id == id }) else { return }
        pending = message
        forget([id])
    }

    func replacePendingPhotos(_ photos: [Photo]) {
        pending?.photos = photos.map(\.id)
        pending?.photoPreviews = photos
    }

    func forget(_ ids: Set<String>) { outbox.removeAll { ids.contains($0.id) } }

    private func clearEditor() { text = ""; photos = []; reply = nil; task = nil; extraTasks = []; contextRecords = nil }
}
