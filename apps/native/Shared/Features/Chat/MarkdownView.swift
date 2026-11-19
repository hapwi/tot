import SwiftUI
import EnrichedMarkdown

/// The native SDK keeps a stable text view and renders updated Markdown off the main actor.
struct MarkdownView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let text: String
    var resultDetails = false
    @ScaledMetric(relativeTo: .subheadline) private var paragraphLineHeight: CGFloat = 24
    @ScaledMetric(relativeTo: .footnote) private var tableLineHeight: CGFloat = 22

    var body: some View {
        let entry = store.replyLayout.entry(for: text)
        if let paragraphs = entry.paragraphs {
            VStack(alignment: .leading, spacing: resultDetails ? 8 : 12) {
                ForEach(paragraphs.indices, id: \.self) { index in
                    Text(verbatim: String(paragraphs[index]))
                        .font(.tot(.subheadline)).lineSpacing(max(0, paragraphLineHeight - TotTypography.uiFont(.subheadline, size: 15).lineHeight))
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

    private var richText: some View {
        EnrichedMarkdownText(text)
            .markdownTheme {
                Paragraph().lineHeight(paragraphLineHeight).font(.tot(.subheadline)).foregroundStyle(theme.foreground).marginBottom(resultDetails ? 8 : 12)
                Heading(1).font(.tot(.title3)).foregroundStyle(theme.foreground)
                Heading(2).font(.tot(.headline)).foregroundStyle(theme.foreground)
                Heading(3).font(.tot(.subheadline, weight: .medium)).foregroundStyle(theme.foreground)
                EnrichedMarkdown.Table().lineHeight(tableLineHeight)
                Blockquote().font(.tot(.subheadline)).lineHeight(paragraphLineHeight)
                    .foregroundStyle(theme.foreground).background(theme.muted)
                    .border(theme.border, width: 3).gapWidth(12).marginBottom(resultDetails ? 8 : 12)
                if resultDetails {
                    Link().foregroundStyle(theme.foreground).underline()
                } else {
                    Link().foregroundStyle(.tint).underline()
                }
                CodeBlock().font(.system(.footnote, design: .monospaced))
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
