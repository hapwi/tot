import SwiftUI
import EnrichedMarkdown

/// The native SDK keeps a stable text view and renders updated Markdown off the main actor.
struct MarkdownView: View {
    let text: String
    var resultDetails = false
    @ScaledMetric(relativeTo: .subheadline) private var paragraphLineHeight: CGFloat = 24
    @ScaledMetric(relativeTo: .footnote) private var tableLineHeight: CGFloat = 22

    var body: some View {
        EnrichedMarkdownText(text)
            .markdownTheme {
                Paragraph().lineHeight(paragraphLineHeight).font(.tot(.subheadline)).foregroundStyle(TotPalette.foreground).marginBottom(resultDetails ? 8 : 12)
                Heading(1).font(.tot(.title3)).foregroundStyle(TotPalette.foreground)
                Heading(2).font(.tot(.headline)).foregroundStyle(TotPalette.foreground)
                Heading(3).font(.tot(.subheadline, weight: .medium)).foregroundStyle(TotPalette.foreground)
                EnrichedMarkdown.Table().lineHeight(tableLineHeight)
                Blockquote().font(.tot(.subheadline)).lineHeight(paragraphLineHeight)
                    .foregroundStyle(TotPalette.foreground).background(TotPalette.muted)
                    .border(TotPalette.border, width: 3).gapWidth(12).marginBottom(resultDetails ? 8 : 12)
                if resultDetails {
                    Link().foregroundStyle(TotPalette.foreground).underline()
                } else {
                    Link().foregroundStyle(.tint).underline()
                }
                CodeBlock().font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(TotPalette.foreground).background(TotPalette.muted).cornerRadius(12)
            }
            .markdownCodeBlockLayout(.scrollable)
            .markdownTaskListItemToggleEnabled(false)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
