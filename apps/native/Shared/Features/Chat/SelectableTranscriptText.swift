import SwiftUI
import UIKit

/// Uses iOS's selection handles and edit menu. It never edits or scrolls independently.
struct SelectableTranscriptText: UIViewRepresentable {
    let text: AttributedString
    let color: Color
    var lead = false
    var fitWidth = false
    var paragraphSpacing: CGFloat = 0
    var sendDestination: (motion: MessageSendTransitionCoordinator, id: String)? = nil
    @ScaledMetric(relativeTo: .body) private var bodyHeight: CGFloat = 24
    @ScaledMetric(relativeTo: .subheadline) private var leadHeight: CGFloat = 21
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.backgroundColor = .clear
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let font = TotTypography.uiFont(lead ? .subheadline : .body, size: lead ? 15 : 17)
        let style = NSMutableParagraphStyle()
        style.lineSpacing = max(0, (lead ? leadHeight : bodyHeight) - font.lineHeight)
        style.paragraphSpacing = paragraphSpacing
        style.lineBreakMode = .byWordWrapping
        let value = NSMutableAttributedString(attributedString: NSAttributedString(text))
        value.addAttributes([.font: font, .paragraphStyle: style, .foregroundColor: UIColor(color)],
                            range: NSRange(location: 0, length: value.length))
        var offset = 0
        for run in text.runs {
            let length = String(text.characters[run.range]).utf16.count
            let range = NSRange(location: offset, length: length)
            offset += length
            guard let intent = run.inlinePresentationIntent else { continue }
            var traits: UIFontDescriptor.SymbolicTraits = []
            if intent.contains(.stronglyEmphasized) { traits.insert(.traitBold) }
            if intent.contains(.emphasized) { traits.insert(.traitItalic) }
            let base = intent.contains(.code) ? UIFont.monospacedSystemFont(ofSize: font.pointSize, weight: .regular) : font
            let styled = base.fontDescriptor.withSymbolicTraits(traits).map { UIFont(descriptor: $0, size: base.pointSize) } ?? base
            value.addAttribute(.font, value: styled, range: range)
            if intent.contains(.strikethrough) { value.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: range) }
        }
        if view.attributedText != value { view.attributedText = value }
        if let sendDestination { sendDestination.motion.bindDestination(view, id: sendDestination.id) }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
        let available = CGSize(width: width, height: .greatestFiniteMagnitude)
        let contentWidth = fitWidth ? min(width, ceil(uiView.attributedText.boundingRect(
            with: available, options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil
        ).width) + 1) : width
        return CGSize(width: contentWidth, height: ceil(uiView.sizeThatFits(CGSize(width: contentWidth, height: available.height)).height))
    }
}
