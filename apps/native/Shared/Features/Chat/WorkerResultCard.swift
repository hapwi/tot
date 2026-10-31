import SwiftUI

struct WorkerResultCard: View {
    @Environment(TotStore.self) private var store
    let message: ChatMessage
    let result: WorkerResult
    @State private var expanded = false

    private var narrative: String {
        store.tasks.flatMap(\.resultSummaries).first { $0.messageId == message.sourceID }?.summary ?? result.result
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(result.title, systemImage: result.failed ? "exclamationmark.circle" : result.unreported ? "circle.dashed" : "checkmark.circle")
                .font(.subheadline.weight(.semibold))
            Text(result.unreported ? result.summary : narrative.split(separator: "\n").first.map(String.init) ?? "")
                .font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
            HStack {
                Text(result.status).foregroundStyle(result.failed ? TotPalette.destructive : TotPalette.settled)
                Spacer()
                if store.canReply(to: message) {
                    Button("Reply", systemImage: "arrowshape.turn.up.left") { store.reply(to: message) }
                }
                Button(expanded ? "Less" : "Details", systemImage: expanded ? "chevron.up" : "chevron.down") { expanded.toggle() }
            }.font(.caption).buttonStyle(.plain)
            if expanded {
                MarkdownView(text: narrative)
                Button("Copy result", systemImage: "doc.on.doc") { Clipboard.copy(narrative) }
                    .font(.caption).buttonStyle(.plain)
            }
        }
        .padding(14)
        .glassEffect(.regular, in: .rect(cornerRadius: 18))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.worker-result.\(message.sourceID)")
    }
}
