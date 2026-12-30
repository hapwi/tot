import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// A user message in a muted trailing bubble, with long text folded behind Show more.
struct UserMessageView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let message: ChatMessage
    let sendMotion: MessageSendTransitionCoordinator
    @State private var expanded = false
    @State private var launch = false
    @State private var copyingPrompt = false
    private static let leadingClearance: CGFloat = 48
    // Keep the entrance stable through optimistic-to-saved reconciliation.
    @State private var animatesEntrance: Bool

    init(message: ChatMessage, sendMotion: MessageSendTransitionCoordinator, animatesEntrance: Bool) {
        self.message = message
        self.sendMotion = sendMotion
        _animatesEntrance = State(initialValue: animatesEntrance)
    }

    private var animates: Bool { animatesEntrance && !reduceMotion }

    var body: some View {
        let presentation = message.userPresentation
        let content = store.userText.content(for: presentation.text)
        let text = content.source
        let collapsible = content.collapsible
        let images = message.photos?.filter { !$0.isFile } ?? []
        let files = message.photos?.filter(\.isFile) ?? []
        VStack(alignment: .trailing, spacing: 6) {
            if let id = message.reply_to_message_id { ReplyQuote(messageId: id).modifier(sendContext) }
            if let recipient = presentation.recipient {
                let profile = store.personaProfiles[recipient.id]
                HStack(spacing: 6) {
                    PersonaTile(id: recipient.id, icon: profile?.icon, color: profile?.color ?? .slate,
                                updatedAt: profile?.updatedAt ?? "", size: 16)
                    Text("To \(profile?.name ?? recipient.name)")
                        .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                }
                .modifier(sendContext)
            }
            if !images.isEmpty {
                MessageAttachments(photos: images, trailingImages: true)
                    .padding(.leading, Self.leadingClearance)
                    .modifier(sendContext)
            }
            if !text.isEmpty || !content.references.isEmpty || !files.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(content.references, id: \.taskId) { task in TaskReferenceLabel(task: task).modifier(sendContext) }
                    MessageAttachments(photos: files).modifier(sendContext)
                    if let answers = message.questionAnswers, !answers.isEmpty {
                        QuestionAnswerContent(answers: answers, folded: collapsible && !expanded)
                    } else if !text.isEmpty {
                        // The same synchronous renderer must measure optimistic and saved text.
                        let bodyText = SelectableTranscriptText(text: content.attributed, color: theme.foreground,
                            fitWidth: true, sendDestination: animates ? (sendMotion, message.id) : nil)
                        if collapsible && !expanded {
                            bodyText.frame(maxHeight: 176, alignment: .top).clipped()
                                .mask {
                                    LinearGradient(stops: [.init(color: .black, location: 0.6), .init(color: .clear, location: 1)],
                                                   startPoint: .top, endPoint: .bottom)
                                }
                        } else { bodyText }
                    }
                    if collapsible {
                        Button(expanded ? "Show less" : "Show more") { expanded.toggle() }
                            .font(.tot(.caption)).foregroundStyle(theme.mutedForeground).buttonStyle(.plain)
                            .frame(minHeight: 28)
                            .modifier(sendContext)
                    }
                }
                .padding(.horizontal, 16).padding(.vertical, 12)
                .background {
                    if animates {
                        SentBubbleSurface(fill: theme.transcriptBubble, motion: sendMotion, messageID: message.id)
                    } else {
                        RoundedRectangle(cornerRadius: 12).fill(theme.transcriptBubble)
                    }
                }
                .accessibilityIdentifier("tot.bubble.\(message.id)")
                .padding(.leading, Self.leadingClearance)
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
            DeliveryNotice(messageId: message.id).modifier(sendContext)
        }
        .accessibilityElement(children: .contain)
        .onAppear {
            guard store.claimSendEntrance(message.id) else { return }
            launch = true
            store.markSendVisible(message.id)
        }
        .contextMenu {
            if store.connection?.canChat == true, !message.isAgentMessage, message.localEcho != true,
               message.questionAnswers == nil, presentation.recipient == nil {
                Button("Edit and retry", systemImage: "pencil") {
                    Task {
                        guard !copyingPrompt else { return }
                        copyingPrompt = true
                        defer { copyingPrompt = false }
                        do {
                            try await store.copySentPrompt(photos: message.photos ?? []) { files in
                                let reply = message.reply_to_message_id.map {
                                    ComposerDraft.ReplyReference(messageId: $0, excerpt: store.durableMessage($0)?.visibleText ?? "Earlier message",
                                                                 personaID: nil, sourceID: nil)
                                }
                                try store.restoreDraft(presentation.text, photos: files, records: nil, reply: reply)
                            }
                        } catch { store.error = error.localizedDescription }
                    }
                }.disabled(copyingPrompt)
            }
        }
        .accessibilityLabel("You")
        .accessibilityIdentifier("tot.message.\(message.id)")
    }

    private var sendContext: SentContextMotion {
        SentContextMotion(animated: animates, launch: launch)
    }

}

struct QuestionAnswerContent: View {
    @Environment(\.conversationTheme) private var theme
    let answers: [QuestionAnswer]
    var folded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text("Answered").font(.tot(.caption, weight: .medium)).foregroundStyle(theme.mutedForeground)
            ForEach(answers.indices, id: \.self) { index in
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: answers[index].question)
                        .font(.tot(.subheadline)).foregroundStyle(theme.mutedForeground)
                        .lineLimit(folded ? 2 : nil)
                    Text(verbatim: answers[index].answer)
                        .font(.tot(.body)).foregroundStyle(theme.foreground)
                        .lineLimit(folded ? 4 : nil)
                }
                .textSelection(.enabled)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.answered-question")
    }
}

private struct SentContextMotion: ViewModifier {
    let animated: Bool
    let launch: Bool

    func body(content: Content) -> some View {
        if animated {
            content.keyframeAnimator(initialValue: 0.0, trigger: launch) { detail, opacity in
                detail.opacity(opacity)
            } keyframes: { _ in
                // Recipient, attachments and delivery details settle in as the bubble lands.
                LinearKeyframe(0, duration: ComposerMotion.flightDuration * 0.45)
                CubicKeyframe(1, duration: ComposerMotion.flightDuration * 0.5, startVelocity: 0, endVelocity: 0)
            }
        } else {
            content
        }
    }
}

/// Delivery state is read here alone, so a send or receipt does not re-render every visible bubble.
private struct DeliveryNotice: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let messageId: String
    @State private var checking = false
    @State private var offline = false

    var body: some View {
        if !store.directInFlight.contains(messageId), let saved = store.draft.outbox.first(where: { $0.id == messageId }) {
            HStack(spacing: 8) {
                if saved.needsAttachment == true {
                    Text("Attachment unavailable")
                    Button("Edit message") { store.editFailedAttachment(messageId) }
                } else {
                    Text(offline ? "Couldn’t reach host" : "Delivery unconfirmed")
                    Button(checking ? "Checking…" : "Try again") {
                        checking = true
                        Task {
                            defer { checking = false }
                            do { try await store.retrySubmission(messageId); offline = false }
                            catch { offline = true }
                        }
                    }
                    .disabled(checking || store.sending || store.uploading)
                }
            }
            .font(.footnote).foregroundStyle(theme.mutedForeground)
        }
    }
}

/// One response group per durable request: web `AssistantChatRow`. Replies and public activity keep
/// their time order; consecutive activity folds into one work log; a turn error and the reply's
/// copy action and time close the group.
struct ResponseView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let workId: String?
    let messages: [ChatMessage]
    @State private var pendingReveals: Set<String> = []
    /// The speaker of the reply just above; a header names the speaker only where it changes.
    var continues: Speaker? = nil
    var openQuestion: ((String) -> Void)? = nil

    private enum Part: Identifiable {
        case text(ChatMessage)
        case activity([LiveThread.Activity])
        var id: String {
            switch self {
            case .text(let message): "text:\(message.id)"
            case .activity(let items): "activity:\(items[0].id)"
            }
        }
    }

    private var parts: [Part] {
        let activity = workId.map(store.activity(forWork:)) ?? []
        if activity.isEmpty && messages.count <= 1 { return messages.map(Part.text) }
        var entries: [(Date, Either)] = messages.map { message in
            (NativeTimestampParser.parse(message.created_at) ?? Date.distantPast, Either.message(message))
        }
        entries += activity.map { item in
            (item.createdAt.flatMap(NativeTimestampParser.parse) ?? Date.distantFuture, Either.activity(item))
        }
        var parts: [Part] = []
        var activityGroup: [LiveThread.Activity] = []
        for entry in entries.enumerated().sorted(by: { ($0.element.0, $0.offset) < ($1.element.0, $1.offset) }) {
            switch entry.element.1 {
            case .message(let message):
                if !activityGroup.isEmpty { parts.append(.activity(activityGroup)); activityGroup = [] }
                parts.append(.text(message))
            case .activity(let item): activityGroup.append(item)
            }
        }
        if !activityGroup.isEmpty { parts.append(.activity(activityGroup)) }
        return parts
    }
    private enum Either { case message(ChatMessage), activity(LiveThread.Activity) }

    private var outputsByAnchor: [String: [ChatMessage]] {
        var lastTextByRun: [String: Int] = [:]
        for (index, message) in messages.enumerated() where !message.visibleText.isEmpty {
            if let run = message.run_id { lastTextByRun[run] = index }
        }
        var outputs: [String: [ChatMessage]] = [:]
        for (index, message) in messages.enumerated() {
            guard !(message.photos?.isEmpty ?? true) || !(message.artifacts?.isEmpty ?? true) else { continue }
            let anchor = max(index, message.run_id.flatMap { lastTextByRun[$0] } ?? index)
            outputs[messages[anchor].id, default: []].append(message)
        }
        return outputs
    }

    var body: some View {
        let work = store.work(workId)
        let settled = store.settled(workId)
        let parts = self.parts
        let heads = speakerHeads(parts)
        let outputs = outputsByAnchor
        let pending = Set(messages.lazy.filter { $0.streaming == true || pendingReveals.contains($0.id) }.map(\.id))
        let pendingRuns = Set(messages.lazy.filter { pending.contains($0.id) }.compactMap(\.run_id))
        let leads = Set(zip(messages, messages.dropFirst()).compactMap { message, next -> String? in
            let text = message.visibleText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard message.streaming != true, message.speaker == next.speaker,
                  message.run_id == next.run_id, !text.isEmpty, text.utf16.count <= 280,
                  text.firstMatch(of: /(?m)\n\s*\n|^\s*[-*#>|`]/) == nil else { return nil }
            return message.id
        })
        VStack(alignment: .leading, spacing: 10) {
            ForEach(parts) { part in
                switch part {
                case .text(let message):
                    let text = message.visibleText
                    ProjectExchanges(message: message)
                    if heads.contains(message.id), message.personaSetup == nil { SpeakerHeader(speaker: message.speaker) }
                    VStack(alignment: .leading, spacing: 8) {
                        if let result = WorkerResult(message) {
                            WorkerResultCard(message: message, result: result)
                        } else if let setup = message.personaSetup {
                            PersonaSetupReply(setup: setup, message: message, openQuestion: openQuestion) {
                                if !text.isEmpty { replyText(message) }
                            }
                        } else if !text.isEmpty {
                            replyText(message, lead: leads.contains(message.id))
                        }
                        ForEach(outputs[message.id] ?? []) { output in
                            if !pending.contains(output.id), !store.replyRunWorking(output.run_id),
                               output.run_id.map({ !pendingRuns.contains($0) }) ?? true {
                                MessageAttachments(photos: output.photos ?? [], published: true)
                                ForEach(output.artifacts ?? []) { artifact in
                                    InlineHTMLVisual(reference: artifact.visual, storedArtifact: true)
                                }
                            }
                        }
                        if message.personaReply != nil {
                            if let reports = message.workerDetails, !reports.isEmpty {
                                ProjectWorkerDetailsView(reports: reports)
                            }
                            ForEach(store.state?.coordinator?.worktreeCleanups?.filter { $0.messageId == message.sourceID } ?? []) { card in
                                WorktreeCleanupCard(card: card)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contextMenu {
                        if let reply = replyAction(for: message) {
                            Button("Reply", systemImage: "arrowshape.turn.up.left", action: reply)
                        }
                    }
                    .accessibilityActions {
                        if let reply = replyAction(for: message) { Button("Reply", action: reply) }
                    }
                    .accessibilityIdentifier("tot.reply.\(message.id)")
                case .activity(let items): WorkLogView(items: items, settled: settled)
                }
            }
            if let workId { ConversationResults(workId: workId) }
            if let error = work?.error { TurnErrorRow(text: error) }

        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(speakerName(messages.first?.speaker ?? .tot))
        .accessibilityIdentifier("tot.message.\(messages.first?.id ?? workId ?? "response")")
        .onPreferenceChange(PendingReplyReveal.self) { [reveals = $pendingReveals] in reveals.wrappedValue = $0 }
    }

    private func replyText(_ message: ChatMessage, lead: Bool = false) -> some View {
        PublishedMessageBody(message: message, lead: lead).equatable()
            .foregroundStyle(lead ? theme.mutedForeground : theme.foreground.opacity(0.9))

    }

    /// Messages that open a new speaker group: the first reply after a different speaker.
    private func speakerHeads(_ parts: [Part]) -> Set<String> {
        var heads: Set<String> = []
        var previous = continues
        for part in parts {
            guard case .text(let message) = part, WorkerResult(message) == nil, message.hasContent else { continue }
            if message.speaker != previous { heads.insert(message.id) }
            previous = message.speaker
        }
        return heads
    }

    private func speakerName(_ speaker: Speaker) -> String {
        if case .persona(let id) = speaker { return store.personaName(id) }
        return store.nickname
    }
    private func replyAction(for message: ChatMessage) -> (@MainActor @Sendable () -> Void)? {
        guard store.canReply(to: message) else { return nil }
        return { store.reply(to: message) }
    }

}

/// A request whose activity or error arrived before its first reply (web `ChatWorkLog`).
struct WorkLogRowView: View {
    @Environment(TotStore.self) private var store
    let workId: String

    var body: some View {
        let work = store.work(workId)
        VStack(alignment: .leading, spacing: 6) {
            let items = store.activity(forWork: workId)
            if !items.isEmpty {
                WorkLogView(items: items, settled: store.settled(workId))
            }
            if let error = work?.error { TurnErrorRow(text: error) }
        }.padding(.horizontal, 4)
    }
}

/// Web `InlineActivity`: one step shows inline; several fold behind the live step or a count.
struct WorkLogView: View {
    @Environment(\.conversationTheme) private var theme
    let items: [LiveThread.Activity]
    let settled: Bool
    @State private var expanded = false

    var body: some View {
        let failed = items.count(where: \.failed)
        let live = settled ? nil : items.last(where: \.running)
        if items.count < 2 {
            rows
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Button { expanded.toggle() } label: {
                    HStack(spacing: 8) {
                        if let live { ProgressView().controlSize(.mini); Text(live.label).lineLimit(1) }
                        else { Image(systemName: "wrench").imageScale(.small); Text("\(items.count) activity steps") }
                        if failed > 0 { Text("\(failed) failed").font(.tot(.caption)).foregroundStyle(theme.destructive) }
                        Image(systemName: "chevron.right").imageScale(.small).rotationEffect(.degrees(expanded ? 90 : 0))
                        Spacer(minLength: 0)
                    }
                    .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                    .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                if expanded { rows.padding(.leading, 4) }
            }
        }
    }

    private var rows: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(items) { item in ActivityEntryRow(item: item, running: !settled && item.running) }
        }
    }
}

private struct ActivityEntryRow: View {
    @Environment(\.conversationTheme) private var theme
    let item: LiveThread.Activity
    let running: Bool
    @State private var open = false

    private var detail: String? {
        let text = item.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return text.isEmpty ? nil : text
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { if detail != nil { open.toggle() } } label: {
                HStack(spacing: 8) {
                    icon.frame(width: 16)
                    Text(item.type == "reasoning" && !running ? "Thought" : item.label)
                        .lineLimit(1).foregroundStyle(item.failed ? theme.destructive : theme.mutedForeground)
                    if detail != nil {
                        Image(systemName: "chevron.right").imageScale(.small).foregroundStyle(theme.mutedForeground.opacity(0.6))
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    Spacer(minLength: 0)
                    if item.failed { Text("Failed").font(.tot(.caption)).foregroundStyle(theme.destructive) }
                    else if running { Text("Running").font(.tot(.caption)).foregroundStyle(theme.mutedForeground) }
                }
                .font(.tot(.footnote)).frame(maxWidth: .infinity, minHeight: 32, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(detail == nil)
            if open, let detail {
                Text(verbatim: detail).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                    .lineLimit(40).frame(maxWidth: .infinity, alignment: .leading).padding(10)
                    .background(theme.muted, in: .rect(cornerRadius: 10))
            }
        }
    }

    @ViewBuilder private var icon: some View {
        if running { ProgressView().controlSize(.mini) }
        else if item.failed { Image(systemName: "exclamationmark.circle").foregroundStyle(theme.destructive) }
        else if item.type == "reasoning" { Image(systemName: "brain").foregroundStyle(theme.mutedForeground) }
        else if item.type == "command_execution" { Image(systemName: "terminal").foregroundStyle(theme.mutedForeground) }
        else { Image(systemName: "checkmark").foregroundStyle(theme.mutedForeground) }
    }
}

private struct TurnErrorRow: View {
    @Environment(\.conversationTheme) private var theme
    let text: String
    var body: some View {
        Label { Text(text).textSelection(.enabled) } icon: { Image(systemName: "exclamationmark.circle") }
            .font(.tot(.footnote)).foregroundStyle(theme.destructive)
    }
}

/// The response a user message replied to, quoted above its bubble; tapping scrolls to it.
private struct ReplyQuote: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let messageId: String

    var body: some View {
        let quoted = store.durableMessage(messageId)
        let excerpt = quoted?.replyExcerpt
        let sender = quoted?.personaReply.map { store.personaName($0.id) } ?? store.nickname
        Button { if quoted != nil { store.jumpTarget = messageId } } label: {
            HStack(spacing: 6) {
                ReplyThumbnail(message: quoted)
                Text(excerpt.map { "\(sender): \($0)" } ?? "Replying to an earlier message").lineLimit(1)
            }
            .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
            .padding(.horizontal, 10).frame(minHeight: 28)
            .overlay(alignment: .trailing) { Rectangle().fill(theme.border).frame(width: 2) }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.leading, 48)
        .accessibilityLabel("Reply to \(sender)\(excerpt.map { ": \($0)" } ?? "")")
    }
}

/// A compact quote preview. It reads the original image without adding an attachment to the reply.
struct ReplyThumbnail: View {
    let message: ChatMessage?

    var body: some View {
        if let image = message?.replyImage {
            AttachmentImage(photo: image.photo, edge: 96, linkedImage: image.linked, thumbnailOnly: true)
                .frame(width: 28, height: 28)
                .clipShape(.rect(cornerRadius: 5))
                .id(image.photo.id)
                .accessibilityHidden(true)
        } else {
            Image(systemName: "arrowshape.turn.up.left").imageScale(.small)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
        }
    }
}

/// The task a message refers to (web composer task chip, shown on the sent message).
private struct TaskReferenceLabel: View {
    @Environment(\.conversationTheme) private var theme
    let task: TaskReference

    var body: some View {
        Label(task.title, systemImage: "checklist").lineLimit(1)
            .font(.tot(.caption, weight: .medium)).foregroundStyle(theme.foreground.opacity(0.8))
            .accessibilityLabel("About task: \(task.title)")
    }
}

/// Images show as the picture at a readable size; other files keep a compact chip (web `MessageAttachments`).
struct MessageAttachments: View {
    @Environment(\.conversationTheme) private var theme
    let photos: [Photo]
    var published = false
    var linkedImage = false
    var compact = false
    var trailingImages = false
    @State private var preview: Photo?

    var body: some View {
        if !photos.isEmpty {
            VStack(alignment: trailingImages ? .trailing : .leading, spacing: 8) {
                ForEach(photos) { photo in
                    if published, !compact, let visual = photo.htmlRender, visual.attachmentId == photo.id {
                        InlineHTMLVisual(reference: visual, storedArtifact: true)
                    } else {
                        Button { preview = photo } label: {
                            if compact || photo.isFile {
                                Label(photo.name, systemImage: "paperclip").font(.tot(.caption)).lineLimit(1)
                                    .truncationMode(.middle)
                                    .padding(.horizontal, 10).frame(minHeight: 44)
                                    .background(theme.card, in: .rect(cornerRadius: 10))
                                    .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(theme.border) }
                            } else {
                                AttachmentImage(photo: photo, edge: AttachmentImage.previewEdge, linkedImage: linkedImage)
                                    .frame(maxWidth: published ? 320 : 220)
                                    .frame(height: published ? 220 : 180)
                                    .background(theme.muted)
                                    .clipShape(.rect(cornerRadius: 14))
                                    .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(theme.border) }
                                    .contentShape(.rect(cornerRadius: 14))
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Open \(photo.name)")
                        .accessibilityIdentifier("tot.attachment.\(photo.id)")
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: trailingImages ? .trailing : .leading)
            .sheet(item: $preview) { photo in
                NavigationStack { AttachmentViewer(photo: photo, linkedImage: linkedImage) }.sheetSizing()
            }
        }
    }
}

enum Clipboard {
    static func copy(_ text: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
    }
}

/// An agent-origin message arriving in user-writable Main chat: always leading with verified sender identity.
struct AgentHandoffView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let message: ChatMessage

    var body: some View {
        let sender = store.resolvedSender(for: message)
        let text = message.visibleText
        VStack(alignment: .leading, spacing: 8) {
            MessageSenderHeader(sender: sender, identifier: "tot.sender.\(message.id)")
            AgentMessageInset(id: message.id) {
                MessageAttachments(photos: message.photos ?? [], published: true)
                ForEach(message.artifacts ?? []) { artifact in
                    InlineHTMLVisual(reference: artifact.visual, storedArtifact: true)
                }
                if !text.isEmpty {
                    PublishedMessageBody(message: message).equatable()
                        .foregroundStyle(theme.foreground.opacity(0.9))
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(sender.accessibilityLabel)
        .accessibilityIdentifier("tot.message.\(message.id)")
    }
}

struct AgentMessageInset<Content: View>: View {
    @Environment(\.conversationTheme) private var theme
    let id: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16).padding(.vertical, 12)
            .background(theme.transcriptBubble, in: .rect(cornerRadius: 12))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("tot.agent-bubble.\(id)")
            .padding(.trailing, 48)
    }
}

/// Verified sender identity header matching desktop #1699: Main marble, project icon, persona avatar,
/// worker mark, or muted fallback glyph with "Unknown agent" when unverified.
struct MessageSenderHeader: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let sender: ResolvedMessageSender
    var avatarSize: CGFloat = 22
    let identifier: String

    var body: some View {
        HStack(spacing: 7) {
            avatar
                .frame(width: avatarSize, height: avatarSize)
                .accessibilityHidden(true)
            Text(sender.name)
                .font(.tot(.footnote, weight: .medium))
                .foregroundStyle(theme.foreground.opacity(0.85))
                .lineLimit(1)
            if let role = sender.roleLabel {
                Text(role)
                    .font(.tot(.caption))
                    .foregroundStyle(theme.mutedForeground)
                    .lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .accessibilityLabel(sender.accessibilityLabel)
        .accessibilityIdentifier(identifier)
    }

    @ViewBuilder
    private var avatar: some View {
        switch sender.avatar {
        case .main:
            TotAvatar()
        case .projectBot(_, let projectId, let name):
            ProjectIconView(projectId: projectId, size: avatarSize, name: name)
        case .persona(let id, _):
            let profile = store.personaProfiles[id]
            PersonaTile(id: id, icon: profile?.icon, color: profile?.color ?? .slate,
                        updatedAt: profile?.updatedAt ?? "", size: avatarSize)
        case .worker(let projectId, let name):
            ProjectIconView(projectId: projectId, size: avatarSize, name: name)
        case .unknown:
            Image(systemName: "person.2")
                .font(.system(size: max(10, avatarSize * 0.54), weight: .medium))
                .foregroundStyle(theme.mutedForeground)
                .frame(width: avatarSize, height: avatarSize)
                .background(theme.card, in: RoundedRectangle(cornerRadius: max(4, avatarSize * 0.27), style: .continuous))
        }
    }
}

/// iMessage-style group identity: the saved persona picture and name, or Tot's marble and name.
struct SpeakerHeader: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let speaker: Speaker

    var body: some View {
        HStack(spacing: 8) {
            switch speaker {
            case .persona(let id):
                let profile = store.personaProfiles[id]
                if let profile {
                    Button { store.selectSpeaker(id) } label: {
                        HStack(spacing: 7) {
                            personaLabel(id, profile: profile)
                            Text(profile.projectId != nil ? "Project bot" : "Persona")
                                .font(.tot(.caption))
                                .foregroundStyle(theme.mutedForeground)
                                .accessibilityHidden(true)
                            Image(systemName: "plus")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(theme.mutedForeground)
                                .accessibilityHidden(true)
                        }
                        .padding(.trailing, 8)
                        .frame(minHeight: 44)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(!store.canSelectSpeaker(id))
                    .accessibilityLabel("Message \(store.personaName(id))")
                    .accessibilityIdentifier(speakerIdentifier)
                } else {
                    HStack(spacing: 8) { personaLabel(id, profile: nil) }
                        .frame(minHeight: 44)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier(speakerIdentifier)
                }
            case .tot, .routine:
                HStack(spacing: 8) {
                    TotAvatar().frame(width: 22, height: 22)
                    Text(store.nickname)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier(speakerIdentifier)
            }
        }
        .font(.tot(.footnote, weight: .medium)).foregroundStyle(theme.foreground.opacity(0.85))
        .lineLimit(1)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder
    private func personaLabel(_ id: String, profile: PersonaProfile?) -> some View {
        PersonaTile(id: id, icon: profile?.icon, color: profile?.color ?? .slate, updatedAt: profile?.updatedAt ?? "", size: 22)
            .accessibilityHidden(true)
        Text(store.personaName(id))
    }

    private var speakerIdentifier: String {
        switch speaker {
        case .persona(let id): "tot.persona.\(id)"
        case .tot, .routine: "tot.speaker.tot"
        }
    }
}

/// Only visible transcript headers need a live marble. Keep their layout fixed during scrolling.
struct TotAvatar: View {
    @Environment(\.companionMood) private var mood
    @State private var visible = false

    var body: some View {
        Image(mood == "waiting" ? "MarbleWaiting" : mood == "idle" ? "Marble" : "MarbleWorking")
            .resizable().scaledToFit()
            .hueRotation(.degrees(mood == "settled" ? -60 : 0))
            .overlay { if visible { CompanionView() } }
            .onScrollVisibilityChange(threshold: 0.01) { visible = $0 }
            .accessibilityHidden(true)
    }
}

/// One routine execution: its icon, name and real status, with the replies it produced beneath.
struct RoutineRunView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let run: ConversationRoutineRun
    let messages: [ChatMessage]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if run.active { card }
            if let error = run.error, run.status == "failed" || run.status == "confirming" {
                Text(error).font(.tot(.caption)).foregroundStyle(theme.mutedForeground).padding(.horizontal, 4)
            }
            if !messages.isEmpty || run.workId != nil {
                // The card names the speaker; a header appears only if someone else replies.
                ResponseView(workId: run.workId, messages: messages,
                             continues: run.personaID.map(Speaker.persona) ?? .tot)
            }
            if !run.active { card }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.routine.\(run.id)")
    }

    private var card: some View {
        HStack(spacing: 10) {
            if let id = run.personaID {
                let profile = store.personaProfiles[id]
                PersonaTile(id: id, icon: profile?.icon, color: profile?.color ?? .slate, updatedAt: profile?.updatedAt ?? "", size: 30)
            } else {
                Image(systemName: "calendar.badge.clock").font(.tot(.subheadline)).foregroundStyle(theme.foreground)
                    .frame(width: 30, height: 30).background(theme.muted, in: .rect(cornerRadius: 8)).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(run.title).font(.tot(.subheadline, weight: .medium)).lineLimit(2)
                Text(subtitle).font(.tot(.caption)).foregroundStyle(theme.mutedForeground).lineLimit(1)
            }
            Spacer(minLength: 8)
            HStack(spacing: 4) {
                if run.active { ProgressView().controlSize(.mini) }
                else if run.status == "failed" { Image(systemName: "exclamationmark.circle") }
                else if run.status == "stopped" { Image(systemName: "pause.circle") }
                else { Image(systemName: "checkmark.circle") }
                Text(run.statusLabel)
            }
            .font(.tot(.caption)).foregroundStyle(run.status == "failed" ? theme.destructive : theme.mutedForeground)
            .fixedSize()
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .background(theme.card, in: .rect(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.border) }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Routine \(run.title), \(run.statusLabel)")
    }

    private var subtitle: String {
        let trigger = run.trigger == "event" ? "Event" : run.trigger == "once" ? "One-time" : "Scheduled"
        var parts = [trigger]
        if let id = run.personaID { parts.insert(store.personaName(id), at: 0) }
        if let date = NativeTimestampParser.parse(run.scheduledFor) { parts.append(date.formatted(.dateTime.hour().minute())) }
        return parts.joined(separator: " · ")
    }
}

extension EnvironmentValues {
    @Entry var openProjectChat: (@MainActor (TotStore.PhoneChannel) -> Void)? = nil
}

struct ProjectExchanges: View {
    @Environment(TotStore.self) private var store
    @Environment(\.openProjectChat) private var openChat
    let message: ChatMessage

    var body: some View {
        if let exchanges = message.projectHandoffs, !exchanges.isEmpty {
            DisclosureGroup {
                ForEach(Array(exchanges.enumerated()), id: \.offset) { _, item in
                    VStack(alignment: .leading, spacing: 6) {
                        if let channel = store.phoneChannel(forProjectBot: item.id), let openChat {
                            Button { openChat(channel) } label: {
                                Label(item.name, systemImage: "bubble.left")
                            }
                        } else { Text(item.name).bold() }
                        if let request = item.request, !request.isEmpty {
                            Text("Tot").font(.caption).foregroundStyle(.secondary)
                            Text(request).textSelection(.enabled)
                        }
                        if let reply = item.reply {
                            Text(item.name).font(.caption).foregroundStyle(.secondary)
                            Text(reply).textSelection(.enabled)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
                }
            } label: {
                let names = exchanges.map(\.name).joined(separator: ", ")
                Label(message.role == "user" ? "Tot messaged \(names)" : "Reply from \(names)",
                      systemImage: "bubble.left.and.bubble.right")
                    .lineLimit(2)
            }
            .font(.footnote)
            .tint(.secondary)
            .padding(.vertical, 3)
        }
    }
}
