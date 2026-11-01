import SwiftUI
import EnrichedMarkdown

/// The native SDK keeps a stable text view and renders updated Markdown off the main actor.
struct MarkdownView: View {
    let text: String
    @ScaledMetric(relativeTo: .subheadline) private var paragraphLineHeight: CGFloat = 24
    @ScaledMetric(relativeTo: .footnote) private var tableLineHeight: CGFloat = 22

    var body: some View {
        EnrichedMarkdownText(text)
            .markdownTheme {
                Paragraph().lineHeight(paragraphLineHeight).font(.subheadline).foregroundStyle(TotPalette.foreground).marginBottom(12)
                Heading(1).font(.title3).foregroundStyle(TotPalette.foreground)
                Heading(2).font(.headline).foregroundStyle(TotPalette.foreground)
                Heading(3).font(.subheadline).foregroundStyle(TotPalette.foreground)
                EnrichedMarkdown.Table().lineHeight(tableLineHeight)
                Link().foregroundStyle(.tint).underline()
                CodeBlock().font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(TotPalette.foreground).background(TotPalette.muted).cornerRadius(12)
            }
            .markdownCodeBlockLayout(.scrollable)
            .markdownTaskListItemToggleEnabled(false)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
