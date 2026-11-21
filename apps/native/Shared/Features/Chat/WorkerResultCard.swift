import SwiftUI

struct WorkerResultCard: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let message: ChatMessage
    let result: WorkerResult
    @State private var expanded = false
    @State private var worker: WorkerReference?

    /// The exact thread run that produced this result, from the host's saved worker report.
    private var thread: WorkerReference? {
        store.workerResult(for: message.sourceID).map {
            store.threadReference(threadId: $0.threadId, environmentId: $0.environmentId)
        }
    }

    private var narrative: String { result.result }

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
        guard let thread else { return nil }
        let name = store.agents.first { $0.threadId == thread.threadId }?.projectTitle
        return name?.isEmpty == false ? name : nil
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
            if hasDetails || thread != nil || store.canReply(to: message) {
                Divider()
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 14) { actions(hasDetails) }
                    VStack(alignment: .leading, spacing: 0) { actions(hasDetails) }
                }.padding(.horizontal, 14)
            }
            if expanded && hasDetails {
                Divider()
                HStack {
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
    }
    @ViewBuilder
    private func actions(_ hasDetails: Bool) -> some View {
        if let thread {
            Button("Thread", systemImage: "bubble.left.and.bubble.right") { worker = thread }
                .accessibilityLabel("Open thread for \(result.title)")
        }
        if store.canReply(to: message) {
            Button("Reply", systemImage: "arrowshape.turn.up.left") {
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
