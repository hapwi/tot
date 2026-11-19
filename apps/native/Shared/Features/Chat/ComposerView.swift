import SwiftUI
import PhotosUI
import AVFAudio
import UniformTypeIdentifiers

/// Web `DirectComposer` + `ComposerToolbar`: the editor on top, the model strip and the attach and
/// send controls underneath, on a floating glass surface over the transcript.
struct ComposerView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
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
    /// Debug-only stand-in for a recording session, so layout and transitions can be checked without a microphone.
    @State private var previewVoice = false
    var maxEditorLines = 7

    #if DEBUG
    private static let voicePreviewEnabled = ProcessInfo.processInfo.environment["TOT_UI_VOICE_PREVIEW"] == "1"
    #else
    private static let voicePreviewEnabled = false
    #endif

    private var editable: Bool { store.connection?.canChat == true }
    /// A lasting reason the message cannot be sent; transient sending and upload states are shown on the controls.
    private var blocked: String? {
        guard !store.busy, !store.uploading, store.draft.pending == nil else { return nil }
        return store.sendAvailability.reason
    }

    /// The compact glass sits this far inside the dock; expanded, it spans the dock's full width.
    static let compactInset: CGFloat = 12

    private var expanded: Bool {
        focused || !store.draft.text.isEmpty || !store.draft.photos.isEmpty || store.draft.reply != nil ||
        store.draft.task != nil || store.draft.pending != nil || dynamicTypeSize.isAccessibilitySize
    }

    private var voicePhase: ComposerDictation.Phase { previewVoice ? .recording : dictation.phase }
    private var voiceActive: Bool { voicePhase != .idle }
    /// Scoped to the waveform and the voice controls. Starting or ending dictation never animates
    /// the composer's frame, the transcript inset or the transcript's scrolling.
    private var voiceAnimation: Animation? {
        reduceMotion ? nil : voiceActive ? .smooth(duration: 0.3) : .smooth(duration: 0.22)
    }

    private func cancelVoice() {
        previewVoice = false
        dictation.cancel()
    }

    var body: some View {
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
            editorInput
            if let reason = blocked, !store.draft.text.isEmpty {
                Text(reason).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                    .padding(.horizontal, 16).padding(.bottom, 2)
            }
        }
        .glassEffect(.regular, in: .rect(cornerRadius: 26))
        .padding(.horizontal, expanded ? 0 : Self.compactInset)
        // Status cards docked above follow the glass's leading edge in both sizes.
        .preference(key: ComposerGlassInset.self, value: expanded ? 0 : Self.compactInset)
        // The plus sits outside the glass so its menu presents from the plus alone; UIKit then
        // leaves the composer drawn in place instead of morphing the whole glass into the menu.
        .overlayPreferenceValue(AttachmentSlot.self) { slot in
            GeometryReader { proxy in
                if let slot {
                    let rect = proxy[slot]
                    attachmentControl.frame(width: rect.width, height: rect.height).position(x: rect.midX, y: rect.midY)
                }
            }
        }
        .animation(reduceMotion ? nil : .smooth(duration: 0.3), value: expanded)
        .overlay {
            if dropTargeted { RoundedRectangle(cornerRadius: 26).strokeBorder(Color.primary, lineWidth: 2) }
        }
        .onDisappear { cancelVoice() }
        .task {
            // After the first frame, never on the send tap.
            await Task.yield()
            DesktopDraftRules.prewarm()
            UserMessageTextCache.prewarm()
        }
        .onChange(of: scene) { _, phase in
            if phase == .background { cancelVoice() }
        }
        .onChange(of: store.connection?.instanceId) { _, _ in cancelVoice() }
        .onChange(of: editable) { _, allowed in if !allowed { cancelVoice() } }
        .onChange(of: store.draft.text) { _, text in
            if !text.isEmpty, voiceActive { cancelVoice() }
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

    private var editorInput: some View {
        @Bindable var composer = store
        return ComposerInputLayout(expansion: expanded ? 1 : 0, actionsWidth: stopSlot ? 88 : 44) {
            Circle().fill(Color.secondary.opacity(voiceActive ? 0.16 : 0)).frame(width: 32, height: 32)
                .animation(voiceAnimation, value: voiceActive)
                .frame(width: 44, height: 44)
                .anchorPreference(key: AttachmentSlot.self, value: .bounds) { $0 }
                .accessibilityHidden(true)
            ComposerTextView(text: $composer.composerText,
                focused: Binding(get: { focused }, set: { focused = $0 }),
                editable: editable, voiceActive: voiceActive,
                placeholder: (store.reconnectingConversation ? nil : blocked) ?? "Ask \(store.nickname) anything",
                maximumLines: focused ? maxEditorLines : min(3, maxEditorLines),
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
                .animation(voiceAnimation) { $0.opacity(voiceActive ? 0 : 1) }
                .allowsHitTesting(!voiceActive)
                .accessibilityHidden(voiceActive)
            modelControls.modifier(ComposerModelReveal(progress: expanded ? 1 : 0))
                .animation(voiceAnimation) { $0.opacity(voiceActive ? 0 : 1) }
                .allowsHitTesting(expanded && !voiceActive)
                .accessibilityHidden(!expanded || voiceActive)
            HStack(spacing: 0) {
                if showStop {
                    Button("Stop response", systemImage: "stop.fill") { Task { await store.stop() } }
                        .labelStyle(.iconOnly).font(.caption).frame(width: 44, height: 44)
                        .accessibilityIdentifier("tot.stop")
                        .transition(.identity)
                }
                submissionControl
            }
            DictationWaveform(phase: voicePhase, active: voiceActive, reveal: voiceActive ? 1 : 0, level: {
                previewVoice ? DictationWaveform.previewLevel(at: .now) : dictation.microphoneLevel()
            })
                .animation(voiceAnimation, value: voiceActive)
                .allowsHitTesting(false)
                .zIndex(-1)
        }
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
        let cancelAction: (() -> Void)? = voiceActive ? { cancelVoice() } : nil
        return AttachmentMenuButton(personas: store.personaCommands.map { ($0, store.personaName($0)) },
                             enabled: editable && !store.busy && !store.uploading && store.draft.pending == nil,
                             uploading: store.uploading, cancel: cancelAction) { action in
            switch action {
            case .photos: choosingPhoto = true
            case .file: files = true
            case .persona(let id):
                store.composerText = "/" + id + " " + store.composerText
                focusEditor()
            }
        }
        .photosPicker(isPresented: $choosingPhoto, selection: $photo, matching: .images)
    }

    private var emptyInput: Bool {
        store.draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && store.draft.photos.isEmpty
    }
    /// Reserved through dictation so Cancel, Finish and the waveform keep their slots.
    private var stopSlot: Bool { store.canStop && emptyInput && !store.sending }
    private var showStop: Bool { stopSlot && !voiceActive }

    private var submissionControl: some View {
        let voice = voiceActive || (emptyInput && !store.uploading && !store.sending)
        let enabled = voiceActive ? voicePhase == .recording : voice ? editable && store.draft.pending == nil : store.canSend
        let symbol = switch voicePhase {
        case .idle: voice ? "waveform" : store.activeChatRunId != nil ? "arrow.turn.up.right" : "arrow.up"
        case .preparing, .recording, .transcribing: "checkmark"
        }
        let label = switch voicePhase {
        case .idle: voice ? "Dictate message" : store.sending ? "Sending message" : store.activeChatRunId != nil ? "Steer response" : "Send message"
        case .preparing, .recording: "Finish dictation"
        case .transcribing: "Transcribing dictation"
        }
        return Button {
            if !voice { store.send(); return }
            switch voicePhase {
            case .idle where Self.voicePreviewEnabled:
                previewVoice = true
            case .idle:
                let original = store.composerText
                let host = store.connection?.instanceId
                dictation.start(completion: reduceMotion ? nil : .smooth(duration: 0.28)) { text in
                    guard store.connection?.instanceId == host, store.composerText == original, editable else { return }
                    store.composerText = text
                }
            case .recording where previewVoice: previewVoice = false
            case .recording: dictation.finish()
            case .preparing, .transcribing: break
            }
        } label: {
            ZStack {
                Circle().fill(voiceActive || enabled || store.sending ? Color(uiColor: .label) : Color(uiColor: .secondarySystemFill))
                // Transcription keeps Finish in place and spins inside the same circle.
                if store.sending || voicePhase == .transcribing {
                    ProgressView().controlSize(.small).tint(Color(uiColor: .systemBackground))
                        .transition(.identity)
                } else {
                    Image(systemName: symbol).font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(voiceActive || enabled ? Color(uiColor: .systemBackground) : theme.mutedForeground)
                        .contentTransition(.identity)
                        .transaction { $0.animation = nil }
                        .opacity(voicePhase == .preparing ? 0.5 : 1)
                        .transition(.identity)
                }
            }
            .frame(width: voiceActive ? 34 : 32, height: voiceActive ? 34 : 32)
            .animation(voiceAnimation, value: voiceActive)
            .frame(width: 44, height: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!enabled || (!voice && store.busy))
        .accessibilityIdentifier(voiceActive ? "tot.dictation.finish" : voice ? "tot.dictate" : "tot.send")
        .accessibilityValue(ProcessInfo.processInfo.environment["TOT_TEST_SEND_PROBE"] == "1" ? store.deliveryMeasurement : "")
        .accessibilityLabel(label)
    }
}

private struct AttachmentSlot: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}

private enum ComposerAttachmentAction { case photos, file, persona(String) }

/// Only the plus is the menu's source view. UIKit can lift it independently of the glass
/// enclosing the editor, including when the keyboard occupies the bottom of the window.
private struct AttachmentMenuButton: UIViewRepresentable {
    let personas: [(id: String, name: String)]
    let enabled: Bool
    let uploading: Bool
    let cancel: (() -> Void)?
    let select: (ComposerAttachmentAction) -> Void

    final class Coordinator {
        var cancel: (() -> Void)?
        var symbol: String?
        var showsActivity = false
    }
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIButton {
        let button = UIButton(type: .system)
        button.showsMenuAsPrimaryAction = true
        button.preferredMenuElementOrder = .fixed
        button.addAction(UIAction { [weak coordinator = context.coordinator] _ in coordinator?.cancel?() }, for: .primaryActionTriggered)
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        let symbol = cancel == nil ? "plus" : "xmark"
        let showsActivity = uploading && cancel == nil
        if context.coordinator.symbol != symbol || context.coordinator.showsActivity != showsActivity {
            var configuration = UIButton.Configuration.plain()
            configuration.image = UIImage(systemName: symbol)
            configuration.showsActivityIndicator = showsActivity
            configuration.baseForegroundColor = .secondaryLabel
            UIView.performWithoutAnimation {
                button.configuration = configuration
                button.layoutIfNeeded()
            }
            context.coordinator.symbol = symbol
            context.coordinator.showsActivity = showsActivity
        }
        context.coordinator.cancel = cancel
        button.isEnabled = cancel != nil || enabled
        button.showsMenuAsPrimaryAction = cancel == nil
        button.accessibilityIdentifier = cancel == nil ? "tot.attach" : "tot.dictation.cancel"
        button.accessibilityLabel = cancel != nil ? "Cancel dictation" : uploading ? "Uploading attachments" : "Attach photos or files"
        guard !button.isHeld else { return }
        button.menu = cancel == nil ? options(for: button) : nil
    }

    private func options(for button: UIButton) -> UIMenu {
        var items: [UIMenuElement] = [
            UIAction(title: "Photo library", image: UIImage(systemName: "photo.on.rectangle")) { _ in select(.photos) },
            UIAction(title: "Choose file", image: UIImage(systemName: "folder")) { _ in select(.file) }
        ]
        if !personas.isEmpty {
            items.append(UIAction(title: "Personas", image: UIImage(systemName: "theatermasks"),
                                  attributes: .keepsMenuPresented) { [weak button] _ in
                guard let button else { return }
                let back = UIAction(title: "Back", image: UIImage(systemName: "chevron.left"),
                                    attributes: .keepsMenuPresented) { [weak button] _ in
                    guard let button else { return }
                    button.contextMenuInteraction?.updateVisibleMenu { _ in options(for: button) }
                }
                let choices = personas.map { persona in
                    UIAction(title: persona.name) { _ in select(.persona(persona.id)) }
                }
                button.contextMenuInteraction?.updateVisibleMenu { _ in UIMenu(children: [back] + choices) }
            })
        }
        return UIMenu(children: items)
    }
}

/// Keep metering updates local to the bars so the editor and transcript retain their layout.
/// `reveal` grows each bar from its own centerline and returns it there, without moving the slot.
/// SwiftUI reads `animatableData` off the main actor, so the animatable shell is nonisolated and
/// hands the interpolated value to the main-actor bars, which own the sampled levels.
private nonisolated struct DictationWaveform: View, Animatable {
    let phase: ComposerDictation.Phase
    /// Whether voice input is active; the waveform is an accessibility element only then.
    let active: Bool
    var reveal: CGFloat
    let level: @MainActor () -> CGFloat
    var animatableData: CGFloat {
        get { reveal }
        set { reveal = newValue }
    }

    /// A speech-like level for the microphone-free debug preview.
    static func previewLevel(at date: Date) -> CGFloat {
        let t = date.timeIntervalSinceReferenceDate
        return CGFloat(max(0, 0.45 + 0.35 * sin(t * 7.3) * sin(t * 1.9) + 0.15 * sin(t * 23)))
    }

    @MainActor var body: some View {
        DictationBars(phase: phase, active: active, shown: min(1, max(0, reveal)), level: level)
    }
}

private struct DictationBars: View {
    let phase: ComposerDictation.Phase
    let active: Bool
    let shown: CGFloat
    let level: @MainActor () -> CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let sampleInterval: TimeInterval = 0.075
    @State private var levels = Array(repeating: CGFloat.zero, count: 128)
    @State private var sampledAt = Date.distantPast

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60, paused: reduceMotion || phase != .recording)) { timeline in
            Canvas { context, size in
                guard shown > 0 else { return }
                let pitch: CGFloat = 5
                let count = min(levels.count, Int(ceil(size.width / pitch)) + 1)
                let progress = reduceMotion ? 1 : min(1, max(0, timeline.date.timeIntervalSince(sampledAt) / Self.sampleInterval))
                let newestX = size.width + pitch * (0.5 - progress)
                for index in 0..<count {
                    let level = levels[levels.count - 1 - index]
                    let height = (2 + level * max(0, size.height - 2)) * shown
                    guard height > 0.25 else { continue }
                    let x = newestX - CGFloat(index) * pitch
                    let rect = CGRect(x: x - 1.5, y: (size.height - height) / 2, width: 3, height: height)
                    context.fill(Path(roundedRect: rect, cornerRadius: min(1.5, height / 2)),
                                 with: .color(.primary.opacity((0.35 + Double(level) * 0.65) * Double(shown))))
                }
            }
            .clipped()
        }
        // Hide on the element node itself: hiding an ancestor inside the composer layout leaves this
        // element in the tree once idle. The view stays mounted so the exit animation and levels keep.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(phase == .recording ? "Recording dictation" : "Dictation")
        .accessibilityIdentifier(active ? "tot.dictation.waveform" : "")
        .accessibilityHidden(!active)
        // Reset synchronously so a new session never forms from the previous session's bars.
        .onChange(of: phase) { old, new in
            if old == .idle, new != .idle { levels = Array(repeating: 0, count: levels.count) }
        }
        .task(id: phase) {
            guard phase == .recording else { return }
            while !Task.isCancelled {
                levels = Array(levels.dropFirst()) + [level()]
                sampledAt = .now
                do { try await Task.sleep(for: .seconds(Self.sampleInterval)) } catch { return }
            }
        }
    }
}


/// How far the composer glass currently sits inside the dock's horizontal edges.
struct ComposerGlassInset: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}
