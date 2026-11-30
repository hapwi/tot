import SwiftUI

struct WorkerResultCard: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let message: ChatMessage
    let result: WorkerResult
    @State private var worker: WorkerReference?

    private var link: BackendState.Coordinator.WorkerResultLink? {
        store.workerResult(for: message.sourceID)
    }

    private var thread: WorkerReference? {
        link.map { store.threadReference(threadId: $0.threadId, environmentId: $0.environmentId) }
    }

    private var title: String {
        let project = thread.flatMap { reference in
            store.agents.first { $0.threadId == reference.threadId }?.projectTitle
        }
        return result.requestTitle(savedTitle: link?.title, project: project)
    }

    private var statusColor: Color {
        result.failed ? theme.destructive : result.unreported ? theme.mutedForeground : theme.settled
    }

    private var statusIcon: String {
        result.failed ? "exclamationmark" : result.unreported ? "ellipsis" : "checkmark"
    }

    private var narrative: String { result.unreported ? result.summary : result.result }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            completion
            if let preview = result.compactPreview {
                ResultMarkdown(text: preview, resultDetails: true)
                    .accessibilityIdentifier("tot.worker-result-summary")
                DisclosureGroup("Worker details") {
                    ResultMarkdown(text: narrative, resultDetails: true)
                }
                .font(.tot(.footnote))
            } else if !narrative.isEmpty {
                ResultMarkdown(text: narrative, resultDetails: true)
                    .accessibilityIdentifier("tot.worker-result-summary")
            }
        }
        .sheet(item: $worker) { reference in
            NavigationStack {
                WorkerThreadView(worker: reference)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { worker = nil } } }
            }.sheetSizing()
        }
    }

    private var completion: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 12) {
                Image(systemName: statusIcon)
                    .font(.tot(.footnote, weight: .semibold))
                    .foregroundStyle(statusColor)
                    .frame(width: 34, height: 34)
                    .background(statusColor.opacity(0.14), in: .circle)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(.tot(.subheadline, weight: .semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    Text(result.status)
                        .font(.tot(.caption))
                        .foregroundStyle(theme.mutedForeground)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            if thread != nil || store.canReply(to: message) {
                Rectangle().fill(theme.border).frame(height: 1).accessibilityHidden(true)
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading))
                    : AnyLayout(HStackLayout(spacing: 18))
                layout {
                    if let thread {
                        Button("Thread", systemImage: "bubble.left.and.bubble.right") { worker = thread }
                            .accessibilityLabel("Open thread for \(title)")
                    }
                    if store.canReply(to: message) {
                        Button("Reply", systemImage: "arrowshape.turn.up.left") { store.reply(to: message) }
                    }
                }
                .padding(.horizontal, 14)
                .buttonStyle(WorkerResultActionStyle())
            }
        }
        .font(.tot(.footnote, weight: .medium))
        .foregroundStyle(theme.foreground)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.border).allowsHitTesting(false) }
        .contextMenu {
            if !narrative.isEmpty {
                Button("Copy result", systemImage: "doc.on.doc") { Clipboard.copy(narrative) }
                ShareLink(item: narrative, subject: Text(title))
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.worker-result.\(message.sourceID)")
    }
}

private struct WorkerResultActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(.rect)
            .opacity(configuration.isPressed ? 0.55 : 1)
    }
}

struct ProjectWorkerDetailsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @State private var selected: WorkerReference?
    let reports: [ChatMessage.WorkerDetail]

    var body: some View {
        DisclosureGroup(reports.count == 1 ? "Worker details" : "Worker details (\(reports.count))") {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(reports) { report in
                    Text(report.title).font(.tot(.subheadline, weight: .semibold))
                    ResultMarkdown(text: report.text.isEmpty ? "Worker run \(report.status)." : report.text, resultDetails: true)
                    if report.truncated { Text("The full report is in the worker thread.") }
                    Button("Open worker thread") {
                        selected = store.threadReference(threadId: report.threadId, environmentId: report.environmentId)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.tot(.footnote))
        .tint(theme.mutedForeground)
        .sheet(item: $selected) { reference in
            NavigationStack {
                WorkerThreadView(worker: reference)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { selected = nil } } }
            }.sheetSizing()
        }
    }
}
