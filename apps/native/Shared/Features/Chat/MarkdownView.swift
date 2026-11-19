import SwiftUI
import EnrichedMarkdown

/// The native SDK keeps a stable text view and renders updated Markdown off the main actor.
struct MarkdownView: View {
    @Environment(\.conversationTheme) private var theme
    let text: String
    var resultDetails = false
    @ScaledMetric(relativeTo: .subheadline) private var paragraphLineHeight: CGFloat = 24
    @ScaledMetric(relativeTo: .footnote) private var tableLineHeight: CGFloat = 22

    var body: some View {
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
