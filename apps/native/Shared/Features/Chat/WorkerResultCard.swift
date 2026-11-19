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

    /// The first prose line; a result card is presentation data, never preview text.
    private var preview: String {
        let prose = ResultSegment.prose(narrative).trimmingCharacters(in: .whitespacesAndNewlines)
        return String((result.unreported ? result.summary : prose.split(separator: "\n").first.map(String.init) ?? "").prefix(240))
    }

    private var hasDetails: Bool {
        !result.unreported && narrative.trimmingCharacters(in: .whitespacesAndNewlines) != preview.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        let showsDetails = expanded && hasDetails
        VStack(alignment: .leading, spacing: 8) {
            Label(result.title, systemImage: result.failed ? "exclamationmark.circle" : result.unreported ? "circle.dashed" : "checkmark.circle")
                .font(.tot(.subheadline, weight: .medium)).lineLimit(2)
            if !showsDetails {
                Text((try? AttributedString(markdown: preview, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(preview))
                    .font(.tot(.subheadline)).foregroundStyle(.secondary).lineLimit(hasDetails ? 2 : nil)
                    .accessibilityIdentifier("tot.result-preview")
            }
            HStack {
                Text(result.status).foregroundStyle(result.failed ? theme.destructive : theme.foreground)
                Spacer()
                if let task, let first = task.workers.first {
                    Button(task.workers.count == 1 ? "Thread" : "Threads", systemImage: "bubble.left.and.bubble.right") {
                        if task.workers.count == 1 { worker = first.reference } else { taskDetails = true }
                    }
                    .accessibilityLabel("Open thread for \(result.title)")
                }
                if store.canReply(to: message) {
                    Button("Reply", systemImage: "arrowshape.turn.up.left") {
                        if let task { store.reference(task) }
                        store.reply(to: message)
                    }
                }
                if hasDetails {
                    Button(showsDetails ? "Less" : "Details", systemImage: showsDetails ? "chevron.up" : "chevron.down") { expanded.toggle() }
                }
            }.font(.tot(.caption)).buttonStyle(WorkerResultActionStyle()).labelStyle(.titleOnly).foregroundStyle(.secondary)
            if showsDetails {
                Divider()
                ResultMarkdown(text: narrative, resultDetails: true)
                HStack {
                    if task != nil {
                        Button("Work details", systemImage: "checklist") { taskDetails = true }
                    }
                    Spacer()
                    Button("Copy result", systemImage: "doc.on.doc") { Clipboard.copy(narrative) }
                }.font(.tot(.caption)).buttonStyle(WorkerResultActionStyle()).labelStyle(.titleOnly).foregroundStyle(.secondary)
            }
        }
        .padding(14)
        .tint(.primary)
        .glassEffect(.regular, in: .rect(cornerRadius: 12))
        .contextMenu { Button("Copy result", systemImage: "doc.on.doc") { Clipboard.copy(narrative) } }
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
}

private struct WorkerResultActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.frame(minWidth: 44, minHeight: 44).contentShape(.rect)
            .opacity(configuration.isPressed ? 0.55 : 1)
    }
}
