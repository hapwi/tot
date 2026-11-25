import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// A user message: web `UserChatRow` — a muted bubble on the trailing edge, long text folded
/// behind Show more, and its copy action and time underneath.
struct UserMessageView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var layoutDirection
    let message: ChatMessage
    @State private var expanded = false
    @State private var launch = false
    // Keep the source through optimistic-to-saved reconciliation, even after claiming the entrance.
    @State private var editor: CGRect?

    init(message: ChatMessage, editor: CGRect?) {
        self.message = message
        _editor = State(initialValue: editor)
    }

    var body: some View {
        let presentation = message.userPresentation
        let content = store.userText.content(for: presentation.text)
        let text = content.source
        let collapsible = content.collapsible
        VStack(alignment: .trailing, spacing: 6) {
            if let id = message.reply_to_message_id { ReplyQuote(messageId: id) }
            if let recipient = presentation.recipient {
                let profile = store.personaProfiles[recipient.id]
                HStack(spacing: 6) {
                    PersonaTile(id: recipient.id, icon: profile?.icon, color: profile?.color ?? .slate,
                                updatedAt: profile?.updatedAt ?? "", size: 16)
                    Text("To \(profile?.name ?? recipient.name)")
                        .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                }
            }
            HStack(spacing: 0) {
                Spacer(minLength: 48)
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(content.references, id: \.taskId) { task in TaskReferenceLabel(task: task) }
                    MessageAttachments(photos: message.photos ?? [])
                    if !text.isEmpty {
                        // The same synchronous renderer must measure optimistic and saved text.
                        let bodyText = Text(content.attributed)
                            .modifier(TranscriptBodyStyle()).textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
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
                    }
                }
                .padding(.horizontal, 16).padding(.vertical, 12)
                .modifier(SentBubbleMotion(
                    fill: theme.muted,
                    editor: reduceMotion ? nil : editor,
                    launch: launch,
                    rightToLeft: layoutDirection == .rightToLeft
                ))
                .accessibilityIdentifier("tot.bubble.\(message.id)")
                .contextMenu { Button("Copy", systemImage: "doc.on.doc") { Clipboard.copy(text) } }
            }
            DeliveryNotice(messageId: message.id)
            MessageMeta(text: text, createdAt: message.created_at)
        }
        .accessibilityElement(children: .contain)
        .onAppear {
            guard store.claimSendEntrance(message.id) else { return }
            launch = true
            store.markSendVisible(message.id)
        }
        .accessibilityLabel("You")
        .accessibilityIdentifier("tot.message.\(message.id)")
    }
}

/// The draft lifts before it drifts toward the trailing edge. Its surface forms in flight.
private struct SentBubbleMotion: ViewModifier {
    let fill: Color
    let editor: CGRect?
    let launch: Bool
    let rightToLeft: Bool

    private struct Flight: Sendable {
        var lift = 0.0
        var drift = 0.0
        var surface = 0.0
    }

    func body(content: Content) -> some View {
        if let editor {
            content.keyframeAnimator(initialValue: Flight(), trigger: launch) { message, flight in
                message
                    .background(fill.opacity(flight.surface), in: .rect(cornerRadius: 12))
                    .visualEffect { effect, geometry in
                        let destination = geometry.frame(in: .global)
                        // Align the text insets (editor 5/8, bubble 16/12), not the outer borders.
                        let horizontal = rightToLeft ? editor.maxX + 11 - destination.maxX : editor.minX - 11 - destination.minX
                        let vertical = editor.minY - 4 - destination.minY
                        return effect.offset(x: horizontal * (1 - flight.drift), y: vertical * (1 - flight.lift))
                    }
            } keyframes: { _ in
                KeyframeTrack(\.lift) {
                    CubicKeyframe(1, duration: 0.28, startVelocity: 6, endVelocity: 0)
                }
                KeyframeTrack(\.drift) {
                    CubicKeyframe(1, duration: 0.28, startVelocity: 2.6, endVelocity: 0)
                }
                KeyframeTrack(\.surface) {
                    LinearKeyframe(0, duration: 0.035)
                    CubicKeyframe(1, duration: 0.245, startVelocity: 0, endVelocity: 0)
                }
            }
        } else {
            content.background(fill, in: .rect(cornerRadius: 12))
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

    var body: some View {
        let work = store.work(workId)
        let settled = store.settled(workId)
        let parts = self.parts
        let heads = speakerHeads(parts)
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
                    if heads.contains(message.id), message.personaSetup == nil { SpeakerHeader(speaker: message.speaker) }
                    VStack(alignment: .leading, spacing: 8) {
                        MessageAttachments(photos: message.photos ?? [], published: true)
                        ForEach(message.artifacts ?? []) { artifact in
                            InlineHTMLVisual(reference: artifact.visual, storedArtifact: true)
                        }
                        if let result = WorkerResult(message) {
                            WorkerResultCard(message: message, result: result)
                        } else if let setup = message.personaSetup {
                            PersonaSetupReply(setup: setup, message: message, openQuestion: openQuestion) {
                                if !text.isEmpty { replyText(message) }
                            }
                        } else if !text.isEmpty {
                            replyText(message, lead: leads.contains(message.id))
                        }
                        if message.personaReply != nil {
                            ForEach(store.state?.coordinator?.worktreeCleanups?.filter { $0.messageId == message.sourceID } ?? []) { card in
                                WorktreeCleanupCard(card: card)
                            }
                        }
                    }
                    .accessibilityIdentifier("tot.reply.\(message.id)")
                case .activity(let items): WorkLogView(items: items, settled: settled)
                }
            }
            if let workId { ConversationResults(workId: workId) }
            if let error = work?.error { TurnErrorRow(text: error) }
            if let last = messages.last, last.streaming != true, WorkerResult(last) == nil {
                MessageMeta(text: last.visibleText, createdAt: last.created_at,
                            reply: replyAction(for: last))
            }
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(speakerName(messages.first?.speaker ?? .tot))
        .accessibilityIdentifier("tot.message.\(messages.first?.id ?? workId ?? "response")")
    }

    private func replyText(_ message: ChatMessage, lead: Bool = false) -> some View {
        PublishedMessageBody(message: message, lead: lead).equatable()
            .foregroundStyle(lead ? theme.mutedForeground : theme.foreground.opacity(0.9))
            .contextMenu {
                Button("Copy", systemImage: "doc.on.doc") { Clipboard.copy(message.visibleText) }
                if store.canReply(to: message) {
                    Button("Reply", systemImage: "arrowshape.turn.up.left") { store.reply(to: message) }
                }
            }
            .accessibilityActions {
                if store.canReply(to: message) {
                    Button("Reply") { store.reply(to: message) }
                }
            }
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

/// Web `MessageMeta`: copy with a brief confirmation, then the time.
private struct MessageMeta: View {
    let text: String
    let createdAt: String
    /// Web timeline reply button: Tot responses only, while no submission is pending.
    var reply: (@MainActor () -> Void)? = nil
    @State private var copied = false

    var body: some View {
        HStack(spacing: 2) {
            Button {
                Clipboard.copy(text)
                copied = true
            } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .font(.caption).frame(width: 44, height: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(copied ? "Copied" : "Copy message")
            if let reply {
                Button(action: reply) {
                    Image(systemName: "arrowshape.turn.up.left").font(.caption).frame(width: 44, height: 44).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Reply to message")
            }
            if let date = NativeTimestampParser.parse(createdAt) {
                Text(date, format: .dateTime.hour().minute()).monospacedDigit()
            }
        }
        .font(.tot(.caption2))
        .foregroundStyle(Color(uiColor: .secondaryLabel))
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
}

/// The response a user message replied to, quoted above its bubble; tapping scrolls to it.
private struct ReplyQuote: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let messageId: String

    var body: some View {
        let quoted = store.durableMessage(messageId)
        let excerpt = quoted.map { $0.visibleText.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
        Button { if quoted != nil { store.jumpTarget = messageId } } label: {
            HStack(spacing: 6) {
                Image(systemName: "arrowshape.turn.up.left").imageScale(.small)
                Text(excerpt.map { "\(store.nickname): \($0)" } ?? "Replying to an earlier message").lineLimit(1)
            }
            .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
            .padding(.horizontal, 10).frame(minHeight: 28)
            .overlay(alignment: .trailing) { Rectangle().fill(theme.border).frame(width: 2) }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.leading, 48)
        .accessibilityLabel("Reply to \(store.nickname)\(excerpt.map { ": \($0)" } ?? "")")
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
    @State private var preview: Photo?

    var body: some View {
        if !photos.isEmpty {
            LazyVGrid(columns: [GridItem(published ? .flexible() : .adaptive(minimum: 120), spacing: 8)], alignment: .leading, spacing: 8) {
                ForEach(photos) { photo in
                    Button { preview = photo } label: {
                        if photo.type == "file" {
                            Label(photo.name, systemImage: "paperclip").font(.tot(.caption)).lineLimit(1)
                                .padding(.horizontal, 10).frame(minHeight: 36)
                                .background(theme.card, in: .rect(cornerRadius: 10))
                                .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(theme.border) }
                        } else {
                            AttachmentImage(photo: photo, edge: published ? 1200 : 400)
                                .frame(height: published ? 240 : 140).frame(maxWidth: .infinity)
                                .clipShape(.rect(cornerRadius: 12))
                        }
                    }
                    .buttonStyle(.plain).accessibilityLabel("Open \(photo.name)")
                }
            }
            .sheet(item: $preview) { photo in NavigationStack { AttachmentViewer(photo: photo) }.sheetSizing() }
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
                if profile != nil {
                    Button { store.selectSpeaker(id) } label: {
                        HStack(spacing: 8) {
                            personaLabel(id, profile: profile)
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
private struct TotAvatar: View {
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
