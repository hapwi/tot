import SwiftUI
import EnrichedMarkdown

/// The native SDK keeps a stable text view and renders updated Markdown off the main actor.
struct MarkdownView: View, Equatable {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let text: String
    var resultDetails = false
    var lead = false
    var streaming = false
    /// Stretches of streamed prose still fading in.
    var fades: [StreamFade] = []
    @State private var streamingLayout = ReplyLayoutCache.Entry()
    @ScaledMetric(relativeTo: .body) private var bodyLineHeight: CGFloat = 24
    @ScaledMetric(relativeTo: .subheadline) private var leadLineHeight: CGFloat = 21
    private var paragraphLineHeight: CGFloat { lead ? leadLineHeight : bodyLineHeight }
    @ScaledMetric(relativeTo: .footnote) private var tableLineHeight: CGFloat = 22

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.text == rhs.text && lhs.resultDetails == rhs.resultDetails &&
            lhs.lead == rhs.lead && lhs.streaming == rhs.streaming && lhs.fades == rhs.fades
    }

    var body: some View {
        // New prose can paint in this layout pass. Only actual Markdown needs the background renderer.
        let entry = streaming ? streamingLayout : store.replyLayout.entry(for: text)
        let paragraphs = streaming ? ReplyLayoutCache.proseParagraphs(text) : entry.paragraphs
        if let paragraphs, !streaming {
            SelectableTranscriptText(text: AttributedString(paragraphs.joined(separator: "\n")),
                                     color: lead ? theme.mutedForeground : theme.foreground,
                                     lead: lead, paragraphSpacing: resultDetails ? 8 : 12)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else if let paragraphs {
            VStack(alignment: .leading, spacing: resultDetails ? 8 : 12) {
                ForEach(paragraphs.indices, id: \.self) { index in
                    faded(paragraphs[index])
                        .modifier(TranscriptBodyStyle(lead: lead))
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            MeasuredMarkdown(entry: entry, lineHeight: paragraphLineHeight, compact: resultDetails) {
                richText
            }
        }
    }

    /// A streamed paragraph whose newest words are still fading in.
    private func faded(_ paragraph: Substring) -> Text {
        let start = text.utf16.distance(from: text.startIndex, to: paragraph.startIndex)
        let end = start + paragraph.utf16.count
        let inside = fades.filter { $0.start < end }
        guard !inside.isEmpty else { return Text(verbatim: String(paragraph)) }
        let color = lead ? theme.mutedForeground : theme.foreground
        let units = Array(paragraph.utf16)
        var stops: [(Int, Double)] = [(start, 1)]
        for fade in inside { stops.append((max(fade.start, start), fade.opacity)) }
        var result = Text(verbatim: "")
        for (index, stop) in stops.enumerated() {
            let from = stop.0 - start
            let to = (index + 1 < stops.count ? stops[index + 1].0 : end) - start
            guard to > from else { continue }
            let piece = String(utf16CodeUnits: units[from..<to], count: to - from)
            result = Text("\(result)\(Text(verbatim: piece).foregroundStyle(color.opacity(stop.1)))")
        }
        return result
    }

    private var richText: some View {
        EnrichedMarkdownText(text)
            .markdownTheme {
                Paragraph().lineHeight(paragraphLineHeight).font(.tot(lead ? .subheadline : .body)).foregroundStyle(lead ? theme.mutedForeground : theme.foreground).marginBottom(resultDetails ? 8 : 12)
                Heading(1).font(.tot(.title3)).foregroundStyle(theme.foreground)
                Heading(2).font(.tot(.headline)).foregroundStyle(theme.foreground)
                Heading(3).font(.tot(.subheadline, weight: .medium)).foregroundStyle(theme.foreground)
                EnrichedMarkdown.Table().lineHeight(tableLineHeight)
                Blockquote().font(.tot(.body)).lineHeight(paragraphLineHeight)
                    .foregroundStyle(theme.foreground).background(theme.muted)
                    .border(theme.border, width: 3).gapWidth(12).marginBottom(resultDetails ? 8 : 12)
                if resultDetails {
                    Link().foregroundStyle(theme.foreground).underline()
                } else {
                    Link().foregroundStyle(.tint).underline()
                }
                CodeBlock().font(.custom("OpenMono-Regular", size: 13, relativeTo: .footnote))
                    .foregroundStyle(theme.foreground).background(theme.muted).cornerRadius(12)
            }
            .markdownCodeBlockLayout(.scrollable)
            .markdownTaskListItemToggleEnabled(false)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The SDK starts a new text view empty while its parser works. Reuse the measured extent
/// of this document on return visits so a tall row doesn't first collapse to a single line.
private struct MeasuredMarkdown: Layout {
    let entry: ReplyLayoutCache.Entry
    let lineHeight: CGFloat
    let compact: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let size = subviews[0].sizeThatFits(proposal)
        if size.height > lineHeight {
            entry.width = size.width
            entry.lineHeight = lineHeight
            entry.compact = compact
            entry.height = size.height
        } else if entry.width == size.width, entry.lineHeight == lineHeight, entry.compact == compact {
            return CGSize(width: size.width, height: max(size.height, entry.height))
        }
        return size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, anchor: .topLeading, proposal: .init(width: bounds.width, height: nil))
    }
}
