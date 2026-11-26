import SwiftUI
import PhotosUI
import GameController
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
    /// The caret's UTF-16 offset, for the command list that follows a typed "/".
    @State private var caret = 0
    @State private var projects: [ProjectFolder] = []
    @State private var caretRequest: ComposerTextView.CaretRequest?
    /// Desktop `dismissedSlash`: the "/" token, by position and query, the person closed.
    @State private var dismissedSlash: String?
    /// Debug-only stand-in for a recording session, so layout and transitions can be checked without a microphone.
    @State private var previewVoice = false
    let sendMotion: MessageSendTransitionCoordinator
    var maxEditorLines: CGFloat = 7
    var keyboardExpansion: CGFloat = 0
    var keyboardLift: CGFloat = 0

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
    private static let compactInset: CGFloat = 12

    /// A quote can choose the reply route without removing the separately attached recipients.
    private var showsRecipientChips: Bool {
        (!store.selectedPersonas.isEmpty || store.selectedComposerProject != nil) && store.customizeRequest == nil
    }

    private var needsExpandedLayout: Bool {
        !store.draft.text.isEmpty || !store.draft.photos.isEmpty || store.draft.reply != nil ||
            store.draft.task != nil || !store.draft.extraTasks.isEmpty || store.draft.contextRecords != nil ||
            showsRecipientChips || dynamicTypeSize.isAccessibilitySize
    }

    private var expansion: CGFloat {
        if needsExpandedLayout { return 1 }
        // Clearing a draft doesn't end editing. Let the native keyboard drive the layout.
        return focused && GCKeyboard.coalesced != nil ? 1 : keyboardExpansion
    }

    private var morphProgress: CGFloat { ComposerInputLayout.morphProgress(at: expansion) }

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
        composerSurface
        .onDisappear { cancelVoice() }
        .task {
            // After the first frame, never on the send tap.
            await Task.yield()
            DesktopDraftRules.prewarm()
            UserMessageTextCache.prewarm()
        }
        .onChange(of: scene) { _, phase in
            if phase == .background { cancelVoice(); sendMotion.cancel() }
        }
        .onChange(of: store.connection?.instanceId) { _, _ in cancelVoice() }
        .onChange(of: editable) { _, allowed in if !allowed { cancelVoice() } }
        .onChange(of: store.draft.text) { _, _ in
            if voiceActive { cancelVoice() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { event in
            if let raw = event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
               AVAudioSession.InterruptionType(rawValue: raw) == .began, dictation.phase == .recording {
                dictation.finish()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)) { event in
            if let raw = event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
               let reason = AVAudioSession.RouteChangeReason(rawValue: raw),
               reason == .oldDeviceUnavailable || reason == .noSuitableRouteForCategory {
                dictation.inputRouteChanged()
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
                TaskOwnerThreadView(taskID: item.id)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { openTask = nil } } }
            }.sheetSizing()
        }
        .sheet(isPresented: $settings) { NavigationStack { ComposerSettingsView() }.sheetSizing() }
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

    private var composerSurface: some View {
        let outline = RoundedRectangle(cornerRadius: 26)
        return GlassEffectContainer(spacing: 0) {
            composerContents.glassEffect(.regular, in: outline)
        }
        // Draw the drop ring around the glass, not around its compact-mode margins.
        .overlay {
            outline.strokeBorder(Color.primary, lineWidth: 2)
                .opacity(dropTargeted ? 1 : 0)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .anchorPreference(key: ComposerGlassBounds.self, value: .bounds) { $0 }
        .padding(.horizontal, (1 - morphProgress) * Self.compactInset)
        // Mount both edge controls on their layout slots, outside the glass content that shrinks after a send.
        .overlayPreferenceValue(ComposerControlSlots.self) { slots in
            GeometryReader { proxy in
                if let slot = slots.attachment {
                    let rect = proxy[slot]
                    attachmentControl
                        .animation(voiceAnimation, value: voiceActive)
                        .frame(width: rect.width, height: rect.height)
                        .position(x: rect.midX, y: rect.midY)
                }
                if let slot = slots.submission {
                    let rect = proxy[slot]
                    submissionControl
                        .frame(width: rect.width, height: rect.height)
                        .position(x: rect.midX, y: rect.midY)
                }
            }
        }
        // Keyboard geometry already follows the native transition. Spring only discrete draft changes.
        .animation(reduceMotion ? nil : ComposerMotion.spring, value: needsExpandedLayout)
    }

    private var composerContents: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let token = slashToken, !slashOptions(token).isEmpty { slashMenu(token) }
            if showsRecipientChips { recipientChips }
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
            if let reason = blocked.flatMap({ store.draft.text.isEmpty ? nil : $0 }) ?? store.composerNotice {
                Text(reason).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                    .padding(.horizontal, 16).padding(.bottom, 2)
            }
        }
        .task(id: slashToken == nil ? nil : store.connection?.instanceId) {
            guard slashToken != nil, let api = store.api else { return }
            projects = api.projectFolders.rows ?? []
            await api.warmProjectFolders()
            guard !Task.isCancelled, store.api === api else { return }
            projects = api.projectFolders.rows ?? []
        }
    }

    private var editorInput: some View {
        @Bindable var composer = store
        let progress = morphProgress
        let compactLines = min(3, maxEditorLines)
        // Focus can end before the software keyboard reaches its resting position.
        let lineLimit = compactLines + (maxEditorLines - compactLines)
            * (focused ? 1 : ComposerInputLayout.morphProgress(at: keyboardExpansion))
        return ComposerInputLayout(progress: progress, actionsWidth: !emptyInput ? 88 : 44) {
            Circle().fill(Color.secondary.opacity(voiceActive ? 0.16 : 0)).frame(width: 32, height: 32)
                .animation(voiceAnimation, value: voiceActive)
                .frame(width: 44, height: 44)
                .anchorPreference(key: ComposerControlSlots.self, value: .bounds) { .init(attachment: $0) }
                .accessibilityHidden(true)
            ComposerTextView(text: $composer.composerText,
                focused: Binding(get: { focused }, set: { focused = $0 }),
                editable: editable, voiceActive: voiceActive,
                keyboardLift: keyboardLift, composerCompact: progress == 0,
                maximumLines: lineLimit, sendMotion: sendMotion,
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
                }, caretChanged: { caret = $0 }, caretRequest: caretRequest, removeRecipient: removeLastRecipient)
                .animation(voiceAnimation) { $0.opacity(voiceActive ? 0 : 1) }
                .allowsHitTesting(!voiceActive)
                .accessibilityHidden(voiceActive)
            modelControls.opacity(max(0, (progress - 0.5) * 2))
                .animation(voiceAnimation) { $0.opacity(voiceActive ? 0 : 1) }
                .allowsHitTesting(progress > 0.9 && !voiceActive)
                .accessibilityHidden(progress <= 0.9 || voiceActive)
            Color.clear.frame(width: 44, height: 44)
                .anchorPreference(key: ComposerControlSlots.self, value: .bounds) { .init(submission: $0) }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            DictationWaveform(phase: voicePhase, active: voiceActive, reveal: voiceActive ? 1 : 0, level: {
                previewVoice ? DictationWaveform.previewLevel(at: .now) : dictation.microphoneLevel()
            })
                .animation(voiceAnimation, value: voiceActive)
                .allowsHitTesting(false)
                .zIndex(-1)
            ZStack {
                if !emptyInput && !voiceActive {
                    Button(action: beginVoice) {
                        Image(systemName: "waveform")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(theme.foreground)
                            .frame(width: 44, height: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Continue dictating")
                    .accessibilityIdentifier("tot.dictate")
                    .disabled(!canDictate)
                    .transition(.identity)
                }
            }
            Text((store.reconnectingConversation ? nil : blocked) ?? "Ask \(store.nickname) anything")
                .font(.tot(.callout)).tracking(-0.15)
                .foregroundStyle(Color(uiColor: .secondaryLabel))
                .lineLimit(1)
                .opacity(store.draft.text.isEmpty ? 1 : 0)
                .animation(voiceAnimation) { $0.opacity(voiceActive ? 0 : 1) }
                .allowsHitTesting(false).accessibilityHidden(true)
        }
    }

    private func focusEditor() {
        guard editable else { return }
        focused = true
    }

    private struct TaskSheet: Identifiable { let id: String }

    // MARK: Commands

    /// Desktop's "/" token immediately before the caret: where its slash starts and what follows it.
    private struct SlashToken {
        let start: Int
        let end: Int
        let query: String
        let atStart: Bool
        var key: String { "\(start):\(query)" }
    }

    private struct SlashOption: Identifiable {
        let id: String
        let name: String
        var project: ProjectFolder?
        var subtitle: String { project == nil ? "/" + id : "Project" }
    }

    private var slashToken: SlashToken? {
        guard editable, !voiceActive, store.draft.pending == nil, !store.sending else { return nil }
        let text = store.composerText
        let utf16 = text.utf16
        let end = min(max(0, caret), utf16.count)
        guard let index = utf16.index(utf16.startIndex, offsetBy: end).samePosition(in: text),
              let match = text[..<index].firstMatch(of: /(^|\s)\/([a-zA-Z0-9-]*)$/) else { return nil }
        let start = utf16.distance(from: utf16.startIndex, to: match.output.1.endIndex)
        let token = SlashToken(start: start, end: end, query: String(match.output.2).lowercased(),
                               atStart: text[..<match.output.1.endIndex].allSatisfy(\.isWhitespace))
        return token.key == dismissedSlash ? nil : token
    }

    private func slashOptions(_ token: SlashToken) -> [SlashOption] {
        var options = [SlashOption(id: "actas", name: "Create a persona")]
        if token.atStart { options.append(SlashOption(id: "customize", name: "Customize \(store.nickname)'s look")) }
        options += store.personaSummaries.map { SlashOption(id: $0.id, name: $0.name) }
        options = options.filter { $0.id.hasPrefix(token.query) || $0.name.lowercased().contains(token.query) }
        if store.draft.reply == nil, store.customizeRequest == nil {
            let matchingProjects = projects.filter {
                token.query.isEmpty || $0.title.replacingOccurrences(of: " ", with: "").localizedCaseInsensitiveContains(token.query)
            }.map { SlashOption(id: "project:" + $0.id, name: $0.title, project: $0) }
            options.insert(contentsOf: matchingProjects, at: 0)
        }
        return options
    }

    /// Desktop's command list: picking a persona attaches it, Create a persona attaches persona
    /// creation, and Customize stays in the message as Tot's own request.
    private func slashMenu(_ token: SlashToken) -> some View {
        let options = slashOptions(token)
        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Commands").font(.tot(.caption, weight: .medium)).foregroundStyle(theme.mutedForeground)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button("Hide commands", systemImage: "xmark") { dismissedSlash = token.key }
                    .labelStyle(.iconOnly).imageScale(.small).foregroundStyle(theme.mutedForeground)
                    .frame(width: 44, height: 36).contentShape(.rect)
            }
            .padding(.leading, 12)
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(options) { option in
                        Button { chooseSlash(option, token: token) } label: {
                            HStack(spacing: 10) {
                                if let project = option.project {
                                    ProjectIconView(projectId: project.id)
                                        .frame(width: 28, height: 28)
                                        .background(theme.muted, in: .rect(cornerRadius: 8))
                                } else {
                                    commandTile(option.id, size: 28)
                                }
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(option.name).font(.tot(.subheadline, weight: .medium)).foregroundStyle(theme.foreground)
                                    Text(option.subtitle).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                                }
                                .lineLimit(1)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 12).frame(minHeight: 48).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(option.name), \(option.subtitle)")
                        .accessibilityIdentifier("tot.command.\(option.id)")
                    }
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxHeight: min(CGFloat(options.count) * 48, 216))
        }
        .padding(.top, 4).padding(.bottom, 6)
        .overlay(alignment: .bottom) { Rectangle().fill(theme.border).frame(height: 1).padding(.horizontal, 12) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Commands")
    }

    /// Desktop `chooseSlash`, with the caret placed where the command was.
    private func chooseSlash(_ option: SlashOption, token: SlashToken) {
        let customize = option.id == "customize"
        guard replaceCommand(token, customize: customize), !customize else { return }
        if let project = option.project {
            store.selectedPersonas.removeAll { $0 == "actas" }
            store.selectedComposerProject = project
        } else {
            store.attachPersona(option.id)
        }
        place(caret: token.start)
    }

    private func replaceCommand(_ token: SlashToken, customize: Bool = false) -> Bool {
        let text = store.composerText
        let utf16 = text.utf16
        guard token.end <= utf16.count,
              let start = utf16.index(utf16.startIndex, offsetBy: token.start).samePosition(in: text),
              let end = utf16.index(utf16.startIndex, offsetBy: token.end).samePosition(in: text) else { return false }
        let head = String(text[..<start])
        let after = String(text[end...].drop(while: \.isWhitespace))
        if customize {
            let command = head + "/customize "
            store.composerText = command + after
            dismissedSlash = "\(token.start):customize"
            place(caret: command.utf16.count)
            return true
        }
        var next = head + after
        if next.last?.isWhitespace == true {
            while next.last?.isWhitespace == true { next.removeLast() }
            if after.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { next += " " }
        }
        store.composerText = next.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "" : next
        return true
    }

    private func place(caret location: Int, requestFocus: Bool = true) {
        let location = min(location, store.composerText.utf16.count)
        caret = location
        caretRequest = .init(location: location)
        if requestFocus { focusEditor() }
    }

    /// A persona's own tile, or the plain mask for Create a persona and the palette for Customize.
    @ViewBuilder private func commandTile(_ id: String, size: CGFloat) -> some View {
        if let profile = store.personaProfiles[id] {
            PersonaTile(id: id, icon: profile.icon, color: profile.color, updatedAt: profile.updatedAt, size: size)
        } else {
            Image(systemName: id == "customize" ? "paintpalette" : "theatermasks")
                .font(.system(size: size * 0.45, weight: .medium)).foregroundStyle(theme.mutedForeground)
                .frame(width: size, height: size)
                .background(theme.muted, in: .rect(cornerRadius: size * 0.28))
                .accessibilityHidden(true)
        }
    }

    /// Desktop `composer-act-as`: who the next message goes to, and a remove button that returns to Tot.
    private var recipientChips: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                if let project = store.selectedComposerProject {
                    recipientChip {
                        HStack(spacing: 6) {
                            ProjectIconView(projectId: project.id, size: 16)
                            Text(project.title).lineLimit(1)
                        }
                        .padding(.vertical, 7)
                        clearButton("Remove project") { store.selectedComposerProject = nil }
                    }
                }
                ForEach(store.selectedPersonas, id: \.self) { personaChip($0) }
            }
            .padding(.horizontal, 12).padding(.top, 2)
        }
        .scrollIndicators(.hidden)
    }

    private func personaChip(_ id: String) -> some View {
        let known = store.personaProfiles[id] != nil
        let name = id == "actas" ? "Create a persona" : known ? store.personaName(id) : "/" + id
        return recipientChip {
            HStack(spacing: 6) {
                commandTile(id, size: 16)
                Text(name).fontWeight(.medium).lineLimit(1)
            }
            .padding(.vertical, 7)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(id == "actas" ? "Creating a persona" : "Attached persona \(name)")
            .accessibilityIdentifier("tot.persona.selected")
            clearButton(store.selectedPersonas.count == 1 ? "Remove persona" : "Remove \(name)") {
                store.selectedPersonas.removeAll { $0 == id }
            }
                .accessibilityIdentifier("tot.persona.remove")
        }
    }

    private func removeLastRecipient() -> Bool {
        guard showsRecipientChips, store.draft.pending == nil, !store.sending else { return false }
        if store.selectedPersonas.isEmpty { store.selectedComposerProject = nil }
        else { store.selectedPersonas.removeLast() }
        return true
    }

    private func recipientChip<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: 0, content: content)
            .padding(.leading, 10)
            .font(.tot(.caption))
            .foregroundStyle(theme.foreground)
            .background {
                // Draw a shorter pill inside the row while retaining the remove button’s 44-point target.
                Capsule()
                    .fill(theme.foreground.opacity(0.08))
                    .strokeBorder(theme.foreground.opacity(0.12), lineWidth: 0.5)
                    .padding(.vertical, 7)
                    .allowsHitTesting(false)
            }
    }

    /// Web `composer-reply`: the quoted response, which scrolls the transcript to it, and a clear button.
    private func replyPreview(_ reply: ComposerDraft.ReplyReference) -> some View {
        let message = store.durableMessage(reply.messageId)
        let sender = (reply.personaID ?? message?.personaReply?.id).map(store.personaName) ?? store.nickname
        let excerpt = message?.replyExcerpt ?? ChatMessage.replyExcerpt(reply.excerpt)
        return HStack(spacing: 4) {
            Button { store.jumpTarget = reply.messageId } label: {
                HStack(spacing: 8) {
                    ReplyThumbnail(message: message)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Replying to \(sender)").fontWeight(.medium).foregroundStyle(theme.foreground)
                            .lineLimit(1)
                        Text(excerpt).lineLimit(1).foregroundStyle(theme.foreground.opacity(0.8))
                    }
                    Spacer(minLength: 0)
                }
                .frame(maxWidth: .infinity, minHeight: 36).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Replying to \(sender): \(excerpt)")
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
        // Loading older messages doesn't prevent editing or attaching to the current draft.
        return AttachmentMenuButton(personas: store.personaSummaries.map { ($0.id, $0.name) },
                             enabled: editable && !store.uploading && store.draft.pending == nil,
                             uploading: store.uploading, cancel: cancelAction) { action in
            switch action {
            case .photos: choosingPhoto = true
            case .file: files = true
            case .persona(let id):
                store.attachPersona(id)
                focusEditor()
            }
        }
        .photosPicker(isPresented: $choosingPhoto, selection: $photo, matching: .images)
    }

    private var emptyInput: Bool {
        store.draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && store.draft.photos.isEmpty
    }

    private var canDictate: Bool {
        editable && store.draft.pending == nil && !store.uploading && !store.sending
    }

    private func beginVoice() {
        guard canDictate, !voiceActive else { return }
        if Self.voicePreviewEnabled {
            previewVoice = true
            return
        }
        let original = store.composerText
        let host = store.connection?.instanceId
        dictation.start(completion: reduceMotion ? nil : .smooth(duration: 0.28)) { text in
            guard store.connection?.instanceId == host, store.composerText == original, editable else { return }
            let separator = original.last.map { $0.isWhitespace ? "" : " " } ?? ""
            let draft = original + separator + text
            store.composerText = draft
            place(caret: draft.utf16.count, requestFocus: false)
        }
    }

    private var submissionControl: some View {
        let submitting = store.sending || store.draft.pending != nil
        let stop = !voiceActive && emptyInput && (store.canStop || store.awaitingStopTarget)
        let voice = voiceActive || (!stop && emptyInput && !store.uploading && !submitting)
        let enabled = stop ? store.canStop : voiceActive ? voicePhase == .recording
            : voice ? canDictate : store.canSend && store.composerNotice == nil && !store.busy
        let dimIcon = voicePhase == .preparing || !(stop || voiceActive || enabled || submitting)
        let symbol = switch voicePhase {
        case .idle: stop ? "stop.fill" : voice ? "waveform" : store.activeChatRunId != nil ? "arrow.turn.up.right" : "arrow.up"
        case .preparing, .recording, .transcribing: "checkmark"
        }
        let symbolTransition: ContentTransition = if reduceMotion {
            .identity
        } else if symbol == "waveform" || stop {
            // Clearing a draft swaps the action in place, even if a chip is also being removed.
            .opacity
        } else if !voice {
            // Keep the incoming arrow and outgoing waveform intact throughout the replacement.
            .symbolEffect(.replace.downUp.wholeSymbol, options: .speed(1.25))
        } else {
            .symbolEffect(.replace)
        }
        let label = switch voicePhase {
        case .idle: stop ? (store.canStop ? "Stop response" : "Starting response")
            : voice ? "Dictate message" : submitting ? "Sending message" : store.activeChatRunId != nil ? "Steer response" : "Send message"
        case .preparing, .recording: "Finish dictation"
        case .transcribing: "Transcribing dictation"
        }
        return Button {
            if stop {
                Task { await store.stop() }
                return
            }
            if !voice {
                sendMessage()
                return
            }
            switch voicePhase {
            case .idle: beginVoice()
            case .recording where previewVoice: previewVoice = false
            case .recording: dictation.finish()
            case .preparing, .transcribing: break
            }
        } label: {
            ZStack {
                // Transcription keeps Finish in place and spins inside the same circle.
                if voicePhase == .transcribing {
                    ProgressView().controlSize(.small).tint(Color(uiColor: .systemBackground))
                        .transition(.identity)
                } else {
                    Image(systemName: symbol).font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Color(uiColor: .systemBackground))
                        .contentTransition(symbolTransition)
                        .opacity(dimIcon ? 0.5 : 1)
                        .transition(.identity)
                }
            }
            .animation(reduceMotion ? nil : ComposerMotion.symbol, value: symbol)
        }
        .buttonStyle(ComposerPrimaryButtonStyle())
        .disabled(!enabled)
        .accessibilityIdentifier(voiceActive ? "tot.dictation.finish" : stop ? "tot.stop" : voice ? "tot.dictate" : "tot.send")
        .accessibilityValue(ProcessInfo.processInfo.environment["TOT_TEST_SEND_PROBE"] == "1" ? store.deliveryMeasurement : "")
        .accessibilityLabel(label)
    }

    private func sendMessage() {
        let id = UUID().uuidString
        let animateText = !reduceMotion && sendMotion.begin(id: id)
        store.send(id: id, animateText: animateText)
        guard store.lastOutgoingMessageId == id else { sendMotion.cancel(); return }
        UIImpactFeedbackGenerator(style: .soft).impactOccurred()
    }
}

private struct ComposerPrimaryButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            // A send releases the press and clears attachment rows in the same update.
            // Animate only the feedback, not the button's placement in the resizing composer.
            .animation(reduceMotion ? nil : ComposerMotion.symbol) {
                $0.opacity(configuration.isPressed ? 0.7 : 1)
            }
            .frame(width: 32, height: 32)
            .clipShape(Circle())
            .background(Color(uiColor: .label), in: Circle())
            .frame(width: 44, height: 44).contentShape(.rect)
    }
}

private struct ComposerControlSlots: PreferenceKey {
    var attachment: Anchor<CGRect>?
    var submission: Anchor<CGRect>?

    static var defaultValue: Self { .init() }
    static func reduce(value: inout Self, nextValue: () -> Self) {
        let next = nextValue()
        value.attachment = value.attachment ?? next.attachment
        value.submission = value.submission ?? next.submission
    }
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

    @MainActor final class Coordinator {
        var cancel: (() -> Void)?
        var showsActivity: Bool?
        var personas: [(id: String, name: String)] = []
        var select: ((ComposerAttachmentAction) -> Void)?

        func options(for button: UIButton) -> UIMenu {
            UIMenu(children: [
                UIAction(title: "Photo library", image: UIImage(systemName: "photo.on.rectangle")) { [weak self] _ in self?.select?(.photos) },
                UIAction(title: "Choose file", image: UIImage(systemName: "folder")) { [weak self] _ in self?.select?(.file) },
                UIAction(title: "Personas", image: UIImage(systemName: "theatermasks"),
                         attributes: .keepsMenuPresented) { [weak self, weak button] _ in
                    guard let self, let button else { return }
                    let back = UIAction(title: "Back", image: UIImage(systemName: "chevron.left"),
                                        attributes: .keepsMenuPresented) { [weak self, weak button] _ in
                        guard let self, let button else { return }
                        button.contextMenuInteraction?.updateVisibleMenu { _ in self.options(for: button) }
                    }
                    let create = UIAction(title: "Create a persona", image: UIImage(systemName: "plus")) { [weak self] _ in
                        self?.select?(.persona("actas"))
                    }
                    let choices = self.personas.map { persona in
                        UIAction(title: persona.name, subtitle: "/" + persona.id) { [weak self] _ in
                            self?.select?(.persona(persona.id))
                        }
                    }
                    button.contextMenuInteraction?.updateVisibleMenu { _ in UIMenu(children: [back, create] + choices) }
                },
            ])
        }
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
        let coordinator = context.coordinator
        coordinator.personas = personas
        coordinator.select = select
        let showsActivity = uploading && cancel == nil
        if coordinator.showsActivity != showsActivity {
            var configuration = UIButton.Configuration.plain()
            configuration.image = UIImage(systemName: "plus")
            configuration.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 16, weight: .medium)
            configuration.showsActivityIndicator = showsActivity
            configuration.baseForegroundColor = .label
            UIView.performWithoutAnimation {
                button.configuration = configuration
                button.layoutIfNeeded()
            }
            coordinator.showsActivity = showsActivity
        }
        if (coordinator.cancel == nil) != (cancel == nil) {
            // Rotate the existing plus on the waveform’s animation transaction.
            context.animate {
                button.imageView?.transform = cancel == nil ? .identity : CGAffineTransform(rotationAngle: .pi / 4)
            }
        }
        coordinator.cancel = cancel
        button.isEnabled = cancel != nil || enabled
        button.showsMenuAsPrimaryAction = cancel == nil
        button.accessibilityIdentifier = cancel == nil ? "tot.attach" : "tot.dictation.cancel"
        button.accessibilityLabel = cancel != nil ? "Cancel dictation" : uploading ? "Uploading attachments" : "Attach photos or files"
        guard !button.isHeld else { return }
        // Geometry updates can move the plus every frame. Its menu can read current actions
        // from the coordinator when tapped, so it only needs to be installed once.
        if cancel == nil {
            if button.menu == nil { button.menu = coordinator.options(for: button) }
        } else if button.menu != nil {
            button.menu = nil
        }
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


/// Lets activity pills follow the actual glass edge in the same layout pass.
struct ComposerGlassBounds: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}
