import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// A width-constrained native editor. TextKit wraps before measurement; the editor scrolls, bounces
/// and tracks the caret internally only once its text exceeds the height cap. Updating the draft
/// never replaces the first responder.
struct ComposerTextView: UIViewRepresentable {
    @Environment(\.conversationTheme) private var theme
    @Binding var text: String
    @Binding var focused: Bool
    let editable: Bool
    let voiceActive: Bool
    let placeholder: String
    let maximumLines: Int
    let pasteAttachments: ([NSItemProvider]) -> Void
    /// The caret's UTF-16 offset as the person moves it; programmatic text changes do not report.
    var caretChanged: ((Int) -> Void)? = nil
    /// A one-time caret placement, applied after the text it belongs to.
    var caretRequest: CaretRequest? = nil
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    struct CaretRequest: Equatable {
        let id = UUID()
        let location: Int
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> Container {
        let container = Container()
        let view = container.editor
        view.delegate = context.coordinator
        view.placeholderLabel.textColor = .secondaryLabel
        view.placeholderLabel.isAccessibilityElement = false
        view.placeholderLabel.isUserInteractionEnabled = false
        view.addSubview(view.placeholderLabel)
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
        view.textContainer.lineFragmentPadding = 5
        view.textContainer.widthTracksTextView = true
        view.textContainer.lineBreakMode = .byWordWrapping
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        view.keyboardDismissMode = .interactive
        view.alwaysBounceHorizontal = false
        view.alwaysBounceVertical = false
        view.isScrollEnabled = true
        view.adjustsFontForContentSizeCategory = true
        view.accessibilityLabel = "Message"
        view.accessibilityIdentifier = "tot.composer"
        return container
    }

    func updateUIView(_ container: Container, context: Context) {
        let view = container.editor
        context.coordinator.parent = self
        let font = TotTypography.uiFont(.callout, size: 16)
        if view.font != font { view.font = font }
        if view.voiceActive != voiceActive {
            view.voiceActive = voiceActive
            // A clear tint hides the caret, selection and cursor accessories while speech is captured.
            view.tintColor = voiceActive ? .clear : nil
        }
        view.placeholderLabel.text = placeholder
        view.placeholderLabel.font = font
        view.placeholderLabel.isHidden = !text.isEmpty
        let color = UIColor(theme.foreground)
        if view.textColor != color { view.textColor = color }
        view.pasteAttachments = pasteAttachments
        // Assigning isEditable can end editing; only a real change of chat access may close the keyboard.
        if view.isEditable != editable { view.isEditable = editable }
        // A focused editor keeps its pan for interactive keyboard dismissal; the offset clamp keeps
        // text that fits from moving under that pan.
        if view.alwaysBounceVertical != focused { view.alwaysBounceVertical = focused }
        if view.bounces != (focused || view.overflows) { view.bounces = focused || view.overflows }
        if !view.isSelectable { view.isSelectable = true }
        if view.keyboardDismissMode != .interactive { view.keyboardDismissMode = .interactive }
        context.coordinator.updating = true
        if view.text != text {
            let selection = view.selectedRange
            view.text = text
            view.selectedRange = NSRange(location: min(selection.location, view.text.utf16.count), length: 0)
        }
        if let caretRequest, context.coordinator.appliedCaret != caretRequest.id {
            context.coordinator.appliedCaret = caretRequest.id
            view.selectedRange = NSRange(location: min(max(0, caretRequest.location), view.text.utf16.count), length: 0)
            view.needsSelectionReveal = true
            view.setNeedsLayout()
        }
        context.coordinator.updating = false
        // Replacing the text resets typing attributes, so restore the kerning the sizing pass measures.
        if view.typingAttributes[.kern] as? Double != -0.15 { view.typingAttributes[.kern] = -0.15 }
        // Interactive dismissal temporarily changes responder state while UIKit tracks the
        // finger. Only react to explicit focus requests; reasserting focus on every layout
        // update cancels the native transition and reopens the keyboard.
        if context.coordinator.requestedFocus != focused {
            context.coordinator.requestedFocus = focused
            if focused && editable && !view.isFirstResponder { view.becomeFirstResponder() }
            else if !focused && view.isFirstResponder { view.resignFirstResponder() }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView container: Container, context: Context) -> CGSize? {
        let view = container.editor
        guard let width = proposal.width, width > 0 else { return nil }
        let font = view.font ?? TotTypography.uiFont(.callout, size: 16)
        let minimum = ceil(font.lineHeight) + 16
        let cap = ceil(font.lineHeight) * CGFloat(maximumLines) + 16
        let measured = container.measuredHeight(for: text, width: width, font: font)
        let overflow = measured > cap + 1
        // Text has a scroll range, bounce and indicator only when it genuinely exceeds the height cap.
        if !view.isScrollEnabled { view.isScrollEnabled = true }
        view.overflows = overflow
        view.showsHorizontalScrollIndicator = false
        return CGSize(width: width, height: min(cap, max(minimum, measured)))
    }

    final class Container: UIView {
        let editor = Editor()
        private let storage = NSTextStorage()
        private let layout = NSLayoutManager()
        private let sizingContainer = NSTextContainer(size: .zero)
        private var measuredText: String?
        private var measuredFont: UIFont?

        func measuredHeight(for text: String, width: CGFloat, font: UIFont) -> CGFloat {
            guard !text.isEmpty else { return ceil(font.lineHeight) + 16 }
            if measuredText != text || measuredFont != font {
                // The final empty line needs a glyph to measure its line fragment.
                let sizingText = text.last?.isNewline == true ? text + " " : text
                storage.setAttributedString(NSAttributedString(string: sizingText, attributes: [.font: font, .kern: -0.15]))
                measuredText = text
                measuredFont = font
            }
            let size = CGSize(width: max(1, width), height: .greatestFiniteMagnitude)
            if sizingContainer.size != size { sizingContainer.size = size }
            layout.ensureLayout(for: sizingContainer)
            return ceil(layout.usedRect(for: sizingContainer).height) + 16
        }

        override init(frame: CGRect) {
            super.init(frame: frame)
            sizingContainer.lineFragmentPadding = 5
            sizingContainer.lineBreakMode = .byWordWrapping
            layout.addTextContainer(sizingContainer)
            storage.addLayoutManager(layout)
            editor.contentInsetAdjustmentBehavior = .never
            addSubview(editor)
            if ProcessInfo.processInfo.environment["TOT_UI_VIEWPORT_FIXTURE"] == "1" {
                let probe = StateProbe(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
                probe.editor = editor
                addSubview(probe)
            }
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }
        override func layoutSubviews() {
            super.layoutSubviews()
            if editor.frame != bounds { editor.frame = bounds }
        }
    }

    /// Viewport-fixture probe: UI tests read the editor's live offset, overflow mode and focus,
    /// which the text view's own accessibility value (its text) cannot carry.
    final class StateProbe: UIView {
        weak var editor: Editor?
        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = true
            accessibilityIdentifier = "tot.composer.state"
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }
        override var accessibilityValue: String? {
            get {
                guard let editor else { return nil }
                let offset = editor.contentOffset.y + editor.adjustedContentInset.top
                return "offset=\(Int(offset.rounded())) overflows=\(editor.overflows) focused=\(editor.isFirstResponder)"
            }
            set {}
        }
    }

    final class Editor: UITextView {
        let placeholderLabel = UILabel()
        var voiceActive = false
        override func caretRect(for position: UITextPosition) -> CGRect {
            voiceActive ? .zero : super.caretRect(for: position)
        }

        var pasteAttachments: (([NSItemProvider]) -> Void)?
        private var clipboardHasAttachment: Bool {
            UIPasteboard.general.hasImages || UIPasteboard.general.contains(pasteboardTypes: [UTType.fileURL.identifier, UTType.pdf.identifier])
        }
        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            if action == #selector(paste(_:)), voiceActive { return false }
            if action == #selector(paste(_:)), isEditable, clipboardHasAttachment { return true }
            return super.canPerformAction(action, withSender: sender)
        }
        override func paste(_ sender: Any?) {
            guard !voiceActive else { return }
            guard isEditable, clipboardHasAttachment, let pasteAttachments else { super.paste(sender); return }
            let providers = UIPasteboard.general.itemProviders.filter { provider in
                [UTType.image, .fileURL, .pdf].contains { provider.hasItemConformingToTypeIdentifier($0.identifier) }
            }
            guard !providers.isEmpty else { super.paste(sender); return }
            pasteAttachments(providers)
        }

        /// Set by the sizing pass. While the text fits, the editor holds its resting offset: TextKit's
        /// own content height can exceed the measured frame by a rounding step, and the focused pan
        /// used for keyboard dismissal would otherwise let an empty or short draft drift, bounce or
        /// keep a stale offset after deletion or send.
        var overflows = false {
            didSet {
                guard overflows != oldValue else { return }
                showsVerticalScrollIndicator = overflows
                bounces = alwaysBounceVertical || overflows
                if !overflows { holdRestingOffset() }
                else { needsSelectionReveal = true; setNeedsLayout() }
            }
        }
        private var restingOffset: CGPoint { CGPoint(x: -adjustedContentInset.left, y: -adjustedContentInset.top) }
        private func holdRestingOffset() {
            if super.contentOffset != restingOffset { super.contentOffset = restingOffset }
        }
        override var contentOffset: CGPoint {
            get { super.contentOffset }
            set { super.contentOffset = overflows ? newValue : restingOffset }
        }
        override func setContentOffset(_ offset: CGPoint, animated: Bool) {
            super.setContentOffset(overflows ? offset : restingOffset, animated: animated && overflows)
        }
        override func scrollRectToVisible(_ rect: CGRect, animated: Bool) {
            if overflows { super.scrollRectToVisible(rect, animated: animated) } else { holdRestingOffset() }
        }

        var needsSelectionReveal = false
        private var previousSize = CGSize.zero
        // Adapted from T3 ComposerEditor layout: reveal the caret after the viewport has
        // actually resized, rather than scrolling against its previous collapsed bounds.
        override func layoutSubviews() {
            super.layoutSubviews()
            let inset = textContainerInset
            let padding = textContainer.lineFragmentPadding
            placeholderLabel.frame = CGRect(x: inset.left + padding, y: inset.top,
                width: max(0, bounds.width - inset.left - inset.right - 2 * padding), height: ceil(font?.lineHeight ?? 20))
            let resized = previousSize != bounds.size
            previousSize = bounds.size
            if !overflows { holdRestingOffset() }
            else if isFirstResponder && (needsSelectionReveal || resized),
               let selection = selectedTextRange {
                needsSelectionReveal = false
                scrollRectToVisible(caretRect(for: selection.end), animated: false)
            }
        }
        override func accessibilityPerformEscape() -> Bool { resignFirstResponder() }
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ComposerTextView
        var requestedFocus = false
        var updating = false
        var appliedCaret: UUID?
        init(_ parent: ComposerTextView) { self.parent = parent }
        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            !parent.voiceActive
        }
        func textViewDidChange(_ view: UITextView) {
            parent.text = view.text
            view.invalidateIntrinsicContentSize()
            (view as? Editor)?.needsSelectionReveal = true
            view.setNeedsLayout()
        }
        func textViewDidChangeSelection(_ view: UITextView) {
            guard !updating else { return }
            parent.caretChanged?(view.selectedRange.location + view.selectedRange.length)
        }
        func textViewDidBeginEditing(_ textView: UITextView) { if !parent.focused { parent.focused = true } }
        func textViewDidEndEditing(_ textView: UITextView) { if parent.focused { parent.focused = false } }
    }
}
