import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

/// Web `DirectComposer` + `ComposerToolbar`: the editor on top, the model strip and the attach and
/// send controls underneath, on one opaque rounded surface that never shows the transcript through it.
struct ComposerView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @State private var workflows = false
    @State private var dismissedSuggestion: String?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var photo: PhotosPickerItem?
    @State private var files = false
    private enum AttachmentAction { case file, workflows, focus }
    @State private var attachmentAction: AttachmentAction?
    @State private var attachmentMenu = false
    @State private var dropTargeted = false
    @State private var settings = false
    @State private var openTask: TaskSheet?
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
            if store.draft.pending != nil && !store.sending {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Message delivery needs confirmation. Refresh to check its saved receipt.")
                    HStack(spacing: 16) {
                        Button("Check receipt") { Task { do { try await store.refresh() } catch { store.error = error.localizedDescription } } }
                        Button("Retry exact message") { Task { await store.retrySubmission() } }.disabled(store.busy)
                    }.frame(minHeight: 32)
                }
                .font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                .padding(.horizontal, 16).padding(.top, 12)
            }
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
            ComposerInputLayout(expanded: expanded) {
                attachmentControl
                ComposerTextView(text: $composer.composerText,
                    focused: Binding(get: { focused }, set: { focused = $0 }),
                    editable: editable, maximumLines: focused ? maxEditorLines : min(3, maxEditorLines))
                    .overlay(alignment: .topLeading) {
                        if store.draft.text.isEmpty {
                            Text(blocked ?? "Ask \(store.nickname) anything")
                                .font(.tot(.callout)).foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 5).padding(.vertical, 8)
                                .allowsHitTesting(false).accessibilityHidden(true)
                        }
                    }
                modelControls.opacity(expanded ? 1 : 0)
                    .allowsHitTesting(expanded).accessibilityHidden(!expanded)
                submissionControl
            }
            if let reason = blocked, !store.draft.text.isEmpty {
                Text(reason).font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                    .padding(.horizontal, 16).padding(.bottom, 2)
            }
        }
        .glassEffect(.regular, in: .rect(cornerRadius: 26))
        .overlay {
            if dropTargeted { RoundedRectangle(cornerRadius: 26).strokeBorder(store.tintColor, lineWidth: 2) }
        }
        .sheet(isPresented: $workflows) {
            NavigationStack {
                EverydayWorkflowsView()
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { workflows = false } } }
            }.sheetSizing()
        }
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
                defer { photo = nil; attachmentMenu = false }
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
                    if let data = item.data { await store.upload(data: data, name: "Screenshot.png", mime: "image/png") }
                    if let file = item.file {
                        await store.upload(fileAt: file)
                        try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
                    }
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
            .frame(width: 36, height: 36).contentShape(.rect)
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
                HStack(spacing: 4) {
                    Text(store.modelLabel).lineLimit(1)
                    Image(systemName: "chevron.down").imageScale(.small)
                }
                .font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                .padding(.horizontal, 6).frame(minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain).layoutPriority(-1)
            .accessibilityLabel("Choose conversation model, \(store.modelLabel)")
            Button("Workflows & saved prompts", systemImage: "bookmark") { workflows = true }
                .labelStyle(.iconOnly).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                .frame(width: 44, height: 44).contentShape(.rect)
            Spacer(minLength: 0)
        }
    }

    private var attachmentControl: some View {
        Button { attachmentMenu = true } label: {
            Group {
                if store.uploading { ProgressView().controlSize(.small) }
                else { Image(systemName: "plus").font(.tot(.body)) }
            }
            .foregroundStyle(theme.mutedForeground).frame(width: 44, height: 44).contentShape(.rect)
        }
        .accessibilityLabel(store.uploading ? "Uploading attachments" : "Attach photos or files")
        .accessibilityIdentifier("tot.attach")
        .disabled(store.uploading || store.busy || store.draft.pending != nil || !editable)
        .sheet(isPresented: $attachmentMenu, onDismiss: {
            switch attachmentAction {
            case .file: files = true
            case .workflows: workflows = true
            case .focus: focusEditor()
            case nil: break
            }
            attachmentAction = nil
        }) {
            NavigationStack { attachmentOptions }.sheetSizing(expandable: true)
        }
    }

    private var attachmentOptions: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 4) {
                PhotosPicker(selection: $photo, matching: .images) {
                    Label("Photo library", systemImage: "photo.on.rectangle").frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                }
                Button { attachmentAction = .file; attachmentMenu = false } label: {
                    Label("Choose file", systemImage: "folder").frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                }
                Button { attachmentAction = .workflows; attachmentMenu = false } label: {
                    Label("Workflows & saved prompts", systemImage: "bookmark").frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                }
                if !store.personaCommands.isEmpty {
                    Menu {
                        ForEach(store.personaCommands, id: \.self) { id in
                            Button(store.personaName(id)) {
                                attachmentMenu = false
                                store.composerText = "/" + id + " " + store.composerText
                                attachmentAction = .focus
                            }
                        }
                    } label: { Label("Message a persona", systemImage: "theatermasks").frame(minHeight: 44) }
                }
                PasteButton(payloadType: DroppedAttachment.self) { items in
                    attachmentMenu = false
                    Task {
                        for item in items {
                            if let data = item.data { await store.upload(data: data, name: "Pasted image.png", mime: "image/png") }
                            if let file = item.file {
                                await store.upload(fileAt: file)
                                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
                            }
                        }
                    }
                }
                .labelStyle(.titleAndIcon)
                Text("You can also drop a screenshot or file onto the composer.")
                    .font(.tot(.caption)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true).padding(.top, 8)
            }
            .buttonStyle(.plain).padding(.horizontal, 20).padding(.vertical, 8)
        }
        .navigationTitle("Add to message").inlineNavigationTitle()
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { attachmentMenu = false } } }
    }

    /// Web `ComposerSendButton`: an accent circle with an arrow, a muted circle while there is
    /// nothing to send, a foreground circle with a filled square to stop, a spinner while sending.
    @ViewBuilder
    private var submissionControl: some View {
        let stopAction = store.canStop && store.draft.text.isEmpty && store.draft.photos.isEmpty && !store.sending
        Button {
            Task { if stopAction { await store.stop() } else { await store.send() } }
        } label: {
            ZStack {
                Circle().fill(stopAction ? theme.foreground : store.canSend || store.sending ? store.tintColor : theme.muted)
                if store.sending {
                    ProgressView().controlSize(.small).tint(.white)
                } else if stopAction {
                    Image(systemName: "stop.fill").font(.system(size: 11, weight: .medium)).foregroundStyle(theme.background)
                } else {
                    Image(systemName: "arrow.up").font(.system(size: 15, weight: .medium))
                        .foregroundStyle(store.canSend ? theme.background : theme.mutedForeground.opacity(0.7))
                }
            }
            .frame(width: 32, height: 32)
            .frame(width: 44, height: 44).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .disabled(store.busy || !(stopAction || store.canSend))
        .accessibilityIdentifier("tot.send")
        .accessibilityValue(ProcessInfo.processInfo.environment["TOT_TEST_SEND_PROBE"] == "1" ? store.deliveryMeasurement : "")
        .accessibilityLabel(store.sending ? "Sending message" : stopAction ? "Stop response" : "Send message")
        .accessibilityHint(stopAction ? "Stops the current work" : store.sendAvailability.reason ?? "Send this message to your Tot host")
    }
}
