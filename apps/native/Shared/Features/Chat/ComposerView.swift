import SwiftUI
import PhotosUI
import AVFAudio
import UniformTypeIdentifiers

/// Web `DirectComposer` + `ComposerToolbar`: the editor on top, the model strip and the attach and
/// send controls underneath, on a floating glass surface over the transcript.
struct ComposerView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let openAttachments: () -> Void
    @Binding var attachmentAction: ComposerAttachmentAction?
    @State private var dismissedSuggestion: String?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var photo: PhotosPickerItem?
    @State private var files = false
    @State private var choosingPhoto = false
    @State private var dropTargeted = false
    @State private var settings = false
    @State private var openTask: TaskSheet?
    @Environment(\.scenePhase) private var scene
    @State private var dictation = ComposerDictation()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var focused = false
    var maxEditorLines = 7

    private var editable: Bool { store.connection?.canChat == true }
    /// A lasting reason the message cannot be sent; transient sending and upload states are shown on the controls.
    private var blocked: String? {
        guard !store.busy, !store.uploading, store.draft.pending == nil else { return nil }
        return store.sendAvailability.reason
    }

    private var expanded: Bool {
        focused || !store.draft.text.isEmpty || !store.draft.photos.isEmpty || store.draft.reply != nil ||
        store.draft.task != nil || store.draft.pending != nil || dynamicTypeSize.isAccessibilitySize
    }

    var body: some View {
        @Bindable var composer = store
        VStack(alignment: .leading, spacing: 0) {
            if let id = store.selectedPersona {
                HStack { Label(store.personaName(id), systemImage: "theatermasks"); clearButton("Return to Tot") { store.selectedPersona = nil } }
                    .font(.footnote).padding(.horizontal, 12)
            }
            if let reply = store.draft.reply { replyPreview(reply) }
            if let task = store.draft.task { taskPreview(task) }
            ForEach(store.draft.extraTasks, id: \.taskId) { taskPreview($0) }
            if store.draft.contextRecords != nil {
                HStack { Label("Saved context", systemImage: "paperclip"); clearButton("Remove saved context") { store.clearSavedContext() } }
                    .font(.footnote)
            }
            if !store.draft.photos.isEmpty { attachments }
            if let hint = store.suggestedReply, hint.runId != dismissedSuggestion {
                HStack {
                    Button { store.composerText = hint.text; focusEditor() } label: {
                        Label(hint.text, systemImage: "text.bubble").lineLimit(2).multilineTextAlignment(.leading)
                    }
                    Spacer(minLength: 0)
                    Button("Dismiss suggestion", systemImage: "xmark") { dismissedSuggestion = hint.runId }
                        .labelStyle(.iconOnly).frame(width: 44, height: 44)
                }.font(.subheadline).padding(.horizontal, 14)
            }
            ComposerInputLayout(expansion: expanded ? 1 : 0, actionsWidth: showStop ? 88 : 44) {
                attachmentControl
                ComposerTextView(text: $composer.composerText,
                    focused: Binding(get: { focused }, set: { focused = $0 }),
                    editable: editable, maximumLines: focused ? maxEditorLines : min(3, maxEditorLines),
                    pasteAttachments: { providers in
                        guard editable, !store.uploading, store.draft.pending == nil else { return }
                        Task {
                            for provider in providers {
                                do {
                                    let item: DroppedAttachment = try await withCheckedThrowingContinuation { continuation in
                                        _ = provider.loadTransferable(type: DroppedAttachment.self) { continuation.resume(with: $0) }
                                    }
                                    await importAttachment(item, imageName: "Pasted image.png")
                                } catch { store.error = error.localizedDescription }
                            }
                        }
                    })
                    .overlay(alignment: .topLeading) {
                        if dictation.phase != .idle {
                            DictationWaveform(dictation: dictation)
                                .padding(.horizontal, 5)
                                .frame(maxHeight: .infinity)
                                .allowsHitTesting(false)
                        } else if store.draft.text.isEmpty {
                            Text((store.reconnectingConversation ? nil : blocked) ?? "Ask \(store.nickname) anything")
                                .font(.tot(.callout)).foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 5).padding(.vertical, 8)
                                .allowsHitTesting(false).accessibilityHidden(true)
                        }
                    }
                modelControls.opacity(expanded ? 1 : 0)
                    .allowsHitTesting(expanded).accessibilityHidden(!expanded)
                HStack(spacing: 0) {
                    if showStop {
                        Button("Stop response", systemImage: "stop.fill") { Task { await store.stop() } }
                            .labelStyle(.iconOnly).font(.caption).frame(width: 44, height: 44)
                            .accessibilityIdentifier("tot.stop")
                    }
                    submissionControl
                }
            }
            if let reason = blocked, !store.draft.text.isEmpty {
                Text(reason).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                    .padding(.horizontal, 16).padding(.bottom, 2)
            }
        }
        .glassEffect(.regular, in: .rect(cornerRadius: 26))
        .padding(.horizontal, expanded ? 0 : 12)
        .animation(reduceMotion ? nil : .smooth(duration: 0.3), value: expanded)
        .overlay {
            if dropTargeted { RoundedRectangle(cornerRadius: 26).strokeBorder(Color.primary, lineWidth: 2) }
        }
        .onChange(of: attachmentAction) { _, action in
            guard let action else { return }
            attachmentAction = nil
            switch action {
            case .photos: choosingPhoto = true
            case .file: files = true
            case .persona(let id):
                store.composerText = "/" + id + " " + store.composerText
                focusEditor()
            }
        }
        .onDisappear { dictation.cancel() }
        .onChange(of: scene) { _, phase in
            if phase == .background { dictation.cancel() }
        }
        .onChange(of: store.connection?.instanceId) { _, _ in dictation.cancel() }
        .onChange(of: editable) { _, allowed in if !allowed { dictation.cancel() } }
        .onChange(of: store.draft.text) { _, text in
            if !text.isEmpty, dictation.phase != .idle { dictation.cancel() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { event in
            if let raw = event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
               AVAudioSession.InterruptionType(rawValue: raw) == .began, dictation.phase == .recording {
                dictation.finish()
            }
        }
        .alert("Dictation", isPresented: Binding(get: { dictation.notice != nil }, set: { if !$0 { dictation.notice = nil } })) {
            Button("OK") { dictation.notice = nil }
        } message: { Text(dictation.notice ?? "") }
        .onChange(of: store.composerFocusRequest) { _, _ in
            focusEditor()
        }
        .sheet(item: $openTask) { item in
            NavigationStack {
                TaskDetailView(taskID: item.id)
                    .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { openTask = nil } } }
            }.sheetSizing()
        }
        .sheet(isPresented: $settings) { NavigationStack { ComposerSettingsView() }.sheetSizing(expandable: true) }
        .onChange(of: photo) { _, item in
            Task {
                defer { photo = nil }
                do {
                    guard let item, let data = try await item.loadTransferable(type: Data.self) else { return }
                    await store.upload(data: data, name: "Photo.jpg", mime: "image/jpeg")
                } catch { store.error = error.localizedDescription }
            }
        }
        .fileImporter(isPresented: $files, allowedContentTypes: [.item]) { result in
            Task {
                do { await store.upload(fileAt: try result.get()) }
                catch { store.error = error.localizedDescription }
            }
        }
        .dropDestination(for: DroppedAttachment.self) { items, _ in
            guard editable, !store.uploading, store.draft.pending == nil else { return false }
            Task {
                for item in items {
                    await importAttachment(item, imageName: "Screenshot.png")
                }
            }
            return !items.isEmpty
        } isTargeted: { dropTargeted = $0 }
    }

    private func focusEditor() {
        guard editable else { return }
        focused = true
    }

    private struct TaskSheet: Identifiable { let id: String }

    /// Web `composer-reply`: the quoted response, which scrolls the transcript to it, and a clear button.
    private func replyPreview(_ reply: ComposerDraft.ReplyReference) -> some View {
        HStack(spacing: 4) {
            Button { store.jumpTarget = reply.messageId } label: {
                HStack(spacing: 8) {
                    Image(systemName: "arrowshape.turn.up.left").imageScale(.small)
                        .foregroundStyle(theme.foreground.opacity(0.7))
                    Text("Replying to \(store.nickname)").fontWeight(.medium).foregroundStyle(theme.foreground)
                        .fixedSize()
                    Text(reply.excerpt).lineLimit(1).foregroundStyle(theme.foreground.opacity(0.8))
                    Spacer(minLength: 0)
                }
                .frame(maxWidth: .infinity, minHeight: 36).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Replying to \(store.nickname): \(reply.excerpt)")
            .accessibilityHint("Shows the replied message")
            clearButton("Cancel reply") { store.clearReply() }
        }
        .font(.tot(.caption)).padding(.leading, 10)
        .background(theme.muted, in: .rect(cornerRadius: 10))
        .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(theme.border) }
        .padding(.horizontal, 12).padding(.top, 10)
    }

    /// Web `composer-task`: the referenced task, which opens its details, and a remove button.
    private func taskPreview(_ task: TaskReference) -> some View {
        HStack(spacing: 4) {
            Button { openTask = TaskSheet(id: task.taskId) } label: {
                HStack(spacing: 8) {
                    Image(systemName: "checklist").imageScale(.small).foregroundStyle(theme.foreground.opacity(0.7))
                    Text(task.title).fontWeight(.medium).lineLimit(1).foregroundStyle(theme.foreground)
                }
                .frame(minHeight: 36).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open task: \(task.title)\(task.project.isEmpty ? "" : ", \(task.project)")")
            clearButton("Remove task reference") { store.clearTask(task.taskId) }
        }
        .font(.tot(.caption)).padding(.leading, 10)
        .background(theme.muted, in: .rect(cornerRadius: 10))
        .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(theme.border) }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12).padding(.top, 10)
    }

    private func clearButton(_ label: String, action: @escaping @MainActor () -> Void) -> some View {
        Button(label, systemImage: "xmark", action: action)
            .labelStyle(.iconOnly).imageScale(.small).foregroundStyle(theme.mutedForeground)
            .frame(width: 44, height: 44).contentShape(.rect)
            .disabled(store.draft.pending != nil)
    }

    private var attachments: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(store.draft.photos) { photo in
                    HStack(spacing: 6) {
                        if photo.type != "file" {
                            AttachmentImage(photo: photo, edge: 120).frame(width: 36, height: 36)
                                .clipShape(.rect(cornerRadius: 8)).accessibilityHidden(true)
                        } else {
                            Image(systemName: "paperclip").accessibilityHidden(true)
                        }
                        Text(photo.name).lineLimit(1).frame(maxWidth: 140, alignment: .leading)
                        Button("Remove \(photo.name)", systemImage: "xmark.circle.fill") { Task { await store.remove(photo) } }
                            .labelStyle(.iconOnly).foregroundStyle(theme.mutedForeground).frame(width: 44, height: 44)
                    }
                    .font(.tot(.caption)).padding(.leading, 6)
                    .background(theme.muted, in: .rect(cornerRadius: 12))
                }
            }.padding(.horizontal, 12)
        }
        .scrollIndicators(.hidden)
        .padding(.top, 10)
        .disabled(store.draft.pending != nil || store.uploading)
    }

    private var modelControls: some View {
        HStack(spacing: 2) {
            Button { settings = true } label: {
                HStack(spacing: 6) {
                    ProviderMark(driver: store.selectedDriver)
                    Text(store.modelLabel).lineLimit(1)
                    Image(systemName: "chevron.down").imageScale(.small)
                }
                .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                .padding(.horizontal, 6).frame(minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain).layoutPriority(-1)
            .accessibilityLabel("Choose conversation model, \(store.modelLabel)")
            Spacer(minLength: 0)
        }
    }

    private func importAttachment(_ item: DroppedAttachment, imageName: String) async {
        if let data = item.data { await store.upload(data: data, name: imageName, mime: "image/png") }
        if let file = item.file {
            await store.upload(fileAt: file)
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
    }

    private var attachmentControl: some View {
        Button(action: openAttachments) {
            Group {
                if store.uploading { ProgressView().controlSize(.small) }
                else { Image(systemName: "plus").font(.tot(.body)) }
            }
            .foregroundStyle(theme.mutedForeground).frame(width: 44, height: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(store.uploading ? "Uploading attachments" : "Attach photos or files")
        .accessibilityIdentifier("tot.attach")
        .disabled(store.uploading || store.busy || store.draft.pending != nil || !editable)
        .photosPicker(isPresented: $choosingPhoto, selection: $photo, matching: .images)
    }

    private var emptyInput: Bool {
        store.draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && store.draft.photos.isEmpty
    }
    private var showStop: Bool { store.canStop && emptyInput && !store.sending }

    private var submissionControl: some View {
        let voice = dictation.phase != .idle || (emptyInput && !store.uploading && !store.sending)
        let enabled = voice ? editable && store.draft.pending == nil : store.canSend
        let symbol = switch dictation.phase {
        case .idle: voice ? "waveform" : store.activeChatRunId != nil ? "arrow.turn.up.right" : "arrow.up"
        case .recording: "checkmark"
        case .preparing, .transcribing: "xmark"
        }
        let label = switch dictation.phase {
        case .idle: voice ? "Dictate message" : store.sending ? "Sending message" : store.activeChatRunId != nil ? "Steer response" : "Send message"
        case .recording: "Finish dictation"
        case .preparing, .transcribing: "Cancel dictation"
        }
        return Button {
            if !voice { store.send(); return }
            switch dictation.phase {
            case .idle:
                let original = store.composerText
                let host = store.connection?.instanceId
                dictation.start { text in
                    guard store.connection?.instanceId == host, store.composerText == original, editable else { return }
                    store.composerText = text
                }
            case .recording: dictation.finish()
            case .preparing, .transcribing: dictation.cancel()
            }
        } label: {
            ZStack {
                Circle().fill(enabled || store.sending ? Color(uiColor: .label) : Color(uiColor: .secondarySystemFill))
                if store.sending {
                    ProgressView().controlSize(.small).tint(Color(uiColor: .systemBackground))
                } else {
                    Image(systemName: symbol).font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(enabled ? Color(uiColor: .systemBackground) : theme.mutedForeground)
                }
            }
            .frame(width: 32, height: 32)
            .frame(width: 44, height: 44).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .disabled(!enabled || (!voice && store.busy))
        .accessibilityIdentifier(voice ? "tot.dictate" : "tot.send")
        .accessibilityValue(ProcessInfo.processInfo.environment["TOT_TEST_SEND_PROBE"] == "1" ? store.deliveryMeasurement : "")
        .accessibilityLabel(label)
    }
}

enum ComposerAttachmentAction: Equatable {
    case photos, file, persona(String)
}

/// Draw within the chat so the editor keeps its first responder and its compact glass surface.
struct ComposerAttachmentOptions: View {
    @Environment(TotStore.self) private var store
    @State private var pickingPersona = false
    let select: (ComposerAttachmentAction) -> Void

    var body: some View {
        ViewThatFits(in: .vertical) {
            options
            ScrollView { options }
        }
        .frame(idealWidth: 232, maxWidth: 260)
        .padding(6)
        .glassEffect(.regular, in: .rect(cornerRadius: 22))
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
    }

    private var options: some View {
        VStack(alignment: .leading, spacing: 0) {
            if pickingPersona {
                row("Back", symbol: "chevron.left") { pickingPersona = false }
                ForEach(store.personaCommands, id: \.self) { id in
                    row(store.personaName(id), symbol: "person") { select(.persona(id)) }
                }
            } else {
                row("Photo library", symbol: "photo.on.rectangle") { select(.photos) }
                row("Choose file", symbol: "folder") { select(.file) }
                if !store.personaCommands.isEmpty {
                    row("Personas", symbol: "theatermasks") { pickingPersona = true }
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func row(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label { Text(title).lineLimit(1) } icon: {
                Image(systemName: symbol).frame(width: 30)
            }
            .font(.body).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.horizontal, 10).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// Keep metering updates local to the bars so the editor and transcript retain their layout.
private struct DictationWaveform: View {
    let dictation: ComposerDictation
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var levels = Array(repeating: CGFloat.zero, count: 64)

    var body: some View {
        GeometryReader { geometry in
            let count = min(levels.count, max(1, Int(geometry.size.width / 5)))
            HStack(spacing: 2) {
                ForEach(0..<count, id: \.self) { index in
                    Capsule().fill(.primary)
                        .frame(maxWidth: 3)
                        .frame(height: 3 + levels[levels.count - count + index] * 23)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
            .animation(reduceMotion ? nil : .linear(duration: 0.075), value: levels)
        }
        .frame(height: 28)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(dictation.phase == .recording ? "Recording dictation" : "Dictation")
        .task {
            while !Task.isCancelled {
                if dictation.phase == .recording { levels = Array(levels.dropFirst()) + [dictation.microphoneLevel()] }
                do { try await Task.sleep(for: .milliseconds(75)) } catch { return }
            }
        }
    }
}
