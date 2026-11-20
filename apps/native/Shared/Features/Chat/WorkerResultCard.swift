import SwiftUI

struct WorkerResultCard: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let message: ChatMessage
    let result: WorkerResult
    @State private var expanded = false
    @State private var worker: WorkerReference?
    @State private var taskDetails = false

    private var task: TaskSummary? {
        store.tasks.first { $0.chatMessages.contains(message.sourceID) }
    }

    private var narrative: String {
        task?.resultSummaries.first { $0.messageId == message.sourceID }?.summary ?? result.result
    }

    /// Keep a whole opening sentence when the full result is longer than a chat preview.
    private var preview: String {
        if result.unreported { return result.summary }
        let prose = ResultSegment.prose(narrative).trimmingCharacters(in: .whitespacesAndNewlines)
        guard let line = prose.split(whereSeparator: \.isNewline).first else { return "" }
        if line.count <= 150 { return String(line) }
        let paragraph = String(line)
        var first = ""
        paragraph.enumerateSubstrings(in: paragraph.startIndex..., options: .bySentences) { text, _, _, stop in
            if let text, text.count <= 220 { first = text }
            stop = true
        }
        return first
    }

    private var project: String? {
        if let name = task?.project, !name.isEmpty { return name }
        return nil
    }

    private var title: String {
        if let project, result.title.hasPrefix(project + ": ") {
            return String(result.title.dropFirst(project.count + 2))
        }
        return result.title
    }

    var body: some View {
        let excerpt = preview
        let hasDetails = !result.unreported && narrative.trimmingCharacters(in: .whitespacesAndNewlines) != excerpt
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Label(result.status, systemImage: result.failed ? "exclamationmark.circle.fill" : result.unreported ? "circle.dashed" : "checkmark.circle.fill")
                        .font(.tot(.caption, weight: .medium))
                        .foregroundStyle(result.failed ? theme.destructive : result.unreported ? theme.mutedForeground : theme.settled)
                        .fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 0)
                    if let project {
                        Label(project, systemImage: "folder").font(.tot(.caption))
                            .foregroundStyle(theme.mutedForeground)
                            .multilineTextAlignment(.trailing)
                    }
                }
                Text(title).font(.tot(.headline)).foregroundStyle(theme.foreground)
                    .fixedSize(horizontal: false, vertical: true)
                if expanded && hasDetails {
                    ResultMarkdown(text: narrative, resultDetails: true)
                } else if !excerpt.isEmpty {
                    Text((try? AttributedString(markdown: excerpt, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(excerpt))
                        .font(.tot(.subheadline)).foregroundStyle(theme.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("tot.result-preview")
                }
            }.padding(14)
            if hasDetails || task?.workers.first != nil || store.canReply(to: message) {
                Divider()
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 14) { actions(hasDetails) }
                    VStack(alignment: .leading, spacing: 0) { actions(hasDetails) }
                }.padding(.horizontal, 14)
            }
            if expanded && hasDetails {
                Divider()
                HStack {
                    if task != nil {
                        Button("Work details", systemImage: "checklist") { taskDetails = true }
                    }
                    Spacer()
                    Button("Copy result", systemImage: "doc.on.doc") { Clipboard.copy(narrative) }
                }.padding(.horizontal, 14)
            }
        }
        .font(.tot(.footnote, weight: .medium))
        .buttonStyle(WorkerResultActionStyle())
        .foregroundStyle(theme.foreground)
        .background(theme.card, in: .rect(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.border).allowsHitTesting(false) }
        .contextMenu {
            Button("Copy result", systemImage: "doc.on.doc") { Clipboard.copy(narrative) }
            ShareLink(item: narrative, subject: Text(title))
        }
        .accessibilityActions { Button("Copy result") { Clipboard.copy(narrative) } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.worker-result.\(message.sourceID)")
        .sheet(item: $worker) { reference in
            NavigationStack {
                WorkerThreadView(worker: reference)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { worker = nil } } }
            }.sheetSizing()
        }
        .sheet(isPresented: $taskDetails) {
            if let task {
                NavigationStack {
                    TaskDetailView(taskID: task.id)
                        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { taskDetails = false } } }
                }.sheetSizing()
            }
        }
    }
    @ViewBuilder
    private func actions(_ hasDetails: Bool) -> some View {
        if let task, let first = task.workers.first {
            Button(task.workers.count == 1 ? "Thread" : "Threads", systemImage: "bubble.left.and.bubble.right") {
                if task.workers.count == 1 { worker = first.reference } else { taskDetails = true }
            }.accessibilityLabel("Open thread for \(result.title)")
        }
        if store.canReply(to: message) {
            Button("Reply", systemImage: "arrowshape.turn.up.left") {
                if let task { store.reference(task) }
                store.reply(to: message)
            }
        }
        if hasDetails {
            Button(expanded ? "Less" : "Details", systemImage: expanded ? "chevron.up" : "chevron.down") {
                expanded.toggle()
            }.accessibilityValue(expanded ? "Expanded" : "Collapsed")
        }
    }

}

private struct WorkerResultActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.fixedSize(horizontal: true, vertical: true).frame(minWidth: 44, minHeight: 44).contentShape(.rect)
            .opacity(configuration.isPressed ? 0.55 : 1)
    }
}
