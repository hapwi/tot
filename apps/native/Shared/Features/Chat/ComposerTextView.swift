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
    let keyboardLift: CGFloat
    let composerCompact: Bool
    let maximumLines: CGFloat
    let sendMotion: MessageSendTransitionCoordinator
    let editorLabel: String
    let pasteAttachments: ([NSItemProvider]) -> Void
    /// The caret's UTF-16 offset as the person moves it; programmatic text changes do not report.
    var caretChanged: ((Int) -> Void)? = nil
    /// A one-time caret placement, applied after the text it belongs to.
    var caretRequest: CaretRequest? = nil
    var removeRecipient: (() -> Bool)? = nil
    var editorIdentifier = "tot.composer"
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    struct CaretRequest: Equatable {
        let id = UUID()
        let location: Int
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> Container {
        let container = Container()
        let view = container.editor
        context.coordinator.container = container
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        let inset = ComposerInputLayout.textTopInset
        view.textContainerInset = UIEdgeInsets(top: inset, left: 0, bottom: inset, right: 0)
        view.textContainer.lineFragmentPadding = ComposerInputLayout.textLeadingInset
        view.textContainer.widthTracksTextView = true
        view.textContainer.lineBreakMode = .byWordWrapping
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        view.keyboardDismissMode = .none
        view.alwaysBounceHorizontal = false
        view.alwaysBounceVertical = false
        view.bounces = false
        view.showsHorizontalScrollIndicator = false
        view.showsVerticalScrollIndicator = false
        view.isScrollEnabled = true
        view.adjustsFontForContentSizeCategory = true
        view.accessibilityLabel = editorLabel
        view.accessibilityIdentifier = editorIdentifier
        sendMotion.editor = view
        return container
    }

    func updateUIView(_ container: Container, context: Context) {
        let view = container.editor
        sendMotion.editor = view
        context.coordinator.parent = self
        if view.accessibilityLabel != editorLabel { view.accessibilityLabel = editorLabel }
        let font = TotTypography.uiFont(.callout, size: 16)
        if view.font != font { view.font = font }
        view.voiceActive = voiceActive
        view.composerCompact = composerCompact
        view.updateKeyboardLift(keyboardLift)
        let color = UIColor(theme.foreground)
        if view.textColor != color { view.textColor = color }
        view.pasteAttachments = pasteAttachments
        view.removeRecipient = removeRecipient
        // Assigning isEditable can end editing; only a real change of chat access may close the keyboard.
        if view.isEditable != editable { view.isEditable = editable }
        if !view.isSelectable { view.isSelectable = true }
        context.coordinator.updating = true
        if view.text != text {
            let selection = view.selectedRange
            view.text = text
            view.selectedRange = NSRange(location: min(selection.location, view.text.utf16.count), length: 0)
        }
        let alignment: NSTextAlignment = composerCompact && text.isEmpty ? .center : .natural
        if view.textAlignment != alignment { view.textAlignment = alignment }
        if let caretRequest, context.coordinator.appliedCaret != caretRequest.id {
            context.coordinator.appliedCaret = caretRequest.id
            view.selectedRange = NSRange(location: min(max(0, caretRequest.location), view.text.utf16.count), length: 0)
            view.needsSelectionReveal = true
            view.setNeedsLayout()
        }
        context.coordinator.updating = false
        // Replacing the text resets typing attributes, so restore the kerning the sizing pass measures.
        if view.typingAttributes[.kern] as? Double != -0.15 { view.typingAttributes[.kern] = -0.15 }
        // Reasserting focus on every layout would reopen the keyboard after a transcript scroll.
        let coordinator = context.coordinator
        if coordinator.requestedFocus != focused {
            coordinator.requestedFocus = focused
            if focused && editable && !view.isFirstResponder {
                // Showing the keyboard changes the transcript's inset. Don't start that layout inside updateUIView.
                DispatchQueue.main.async { [weak coordinator, weak view] in
                    guard let coordinator, let view, coordinator.requestedFocus, coordinator.parent.focused,
                          view.window != nil, view.isEditable, !view.isFirstResponder else { return }
                    view.becomeFirstResponder()
                }
            } else if !focused && view.isFirstResponder {
                view.resignFirstResponder()
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView container: Container, context: Context) -> CGSize? {
        let view = container.editor
        guard let width = proposal.width, width > 0 else { return nil }
        let font = view.font ?? TotTypography.uiFont(.callout, size: 16)
        let minimum = ceil(font.lineHeight) + 16
        let cap = ceil(font.lineHeight) * maximumLines + 16
        let measured = container.measuredHeight(at: width, font: font)
        let overflow = measured > cap + 1
        // Text has a scroll range, bounce and indicator only when it genuinely exceeds the height cap.
        if !view.isScrollEnabled { view.isScrollEnabled = true }
        view.overflows = overflow
        return CGSize(width: width, height: min(cap, max(minimum, measured)))
    }

    final class Container: UIView {
        let editor = Editor()
        private var measurement: (text: String, width: CGFloat, font: UIFont, height: CGFloat)?

        // Like T3ComposerEditorView, fit the same text view that draws the draft, independently
        // of its previous viewport height. A shadow text container can wrap a character later.
        func measuredHeight(at width: CGFloat, font: UIFont) -> CGFloat {
            let text = editor.text ?? ""
            if let measurement, measurement.text == text, measurement.width == width, measurement.font == font {
                return measurement.height
            }
            let height = ceil(editor.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
            measurement = (text, width, font, height)
            return height
        }

        func editorDidChange() {
            measurement = nil
            // Measure on the UIKit edit before publishing the text back to SwiftUI.
            if bounds.width > 0, let font = editor.font { _ = measuredHeight(at: bounds.width, font: font) }
            invalidateIntrinsicContentSize()
            editor.invalidateIntrinsicContentSize()
            editor.needsSelectionReveal = true
            editor.setNeedsLayout()
        }

        override init(frame: CGRect) {
            super.init(frame: frame)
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
        private enum KeyboardPresentation { case hidden, openingFromCompact, shown }
        var voiceActive = false { didSet { if voiceActive != oldValue { updateCaretTint() } } }
        var composerCompact = true { didSet { if composerCompact != oldValue { updateCaretTint() } } }
        private var keyboardPresentation = KeyboardPresentation.hidden {
            didSet { if keyboardPresentation != oldValue { updateCaretTint() } }
        }
        private var dismissingKeyboard = false { didSet { if dismissingKeyboard != oldValue { updateCaretTint() } } }
        private var lastKeyboardLift: CGFloat = 0
        private var liftBeforeDismissal: CGFloat?

        override init(frame: CGRect, textContainer: NSTextContainer?) {
            super.init(frame: frame, textContainer: textContainer)
            let center = NotificationCenter.default
            center.addObserver(self, selector: #selector(keyboardWillHide(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)
            center.addObserver(self, selector: #selector(keyboardWillShow(_:)), name: UIResponder.keyboardWillShowNotification, object: nil)
            center.addObserver(self, selector: #selector(keyboardDidShow(_:)), name: UIResponder.keyboardDidShowNotification, object: nil)
            updateCaretTint()
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

        private var hidesCaret: Bool {
            voiceActive || dismissingKeyboard || keyboardPresentation == .openingFromCompact ||
                (composerCompact && keyboardPresentation == .hidden)
        }
        private func updateCaretTint() {
            // Tint also covers the system-inserted caret while UIKit still owns first responder.
            tintColor = hidesCaret ? .clear : nil
        }

        func updateKeyboardLift(_ lift: CGFloat) {
            defer { lastKeyboardLift = lift }
            guard isFirstResponder else { return }
            if lift < lastKeyboardLift - 0.5, lastKeyboardLift > 1, liftBeforeDismissal == nil {
                liftBeforeDismissal = lastKeyboardLift
                dismissingKeyboard = true
            } else if let start = liftBeforeDismissal, lift >= start - 0.5, lift > lastKeyboardLift {
                restoreCaret() // The reader reversed an interactive dismissal.
            }
        }

        func restoreCaret() {
            liftBeforeDismissal = nil
            dismissingKeyboard = false
        }

        @objc private func keyboardWillHide(_ notification: Notification) {
            guard notification.userInfo?[UIResponder.keyboardIsLocalUserInfoKey] as? Bool != false else { return }
            if isFirstResponder { dismissingKeyboard = true }
            keyboardPresentation = .hidden
        }

        @objc private func keyboardWillShow(_ notification: Notification) {
            guard notification.userInfo?[UIResponder.keyboardIsLocalUserInfoKey] as? Bool != false else { return }
            // SwiftUI can commit the final size before UIKit finishes moving the dock on screen.
            if composerCompact { keyboardPresentation = .openingFromCompact }
            if isFirstResponder { restoreCaret() }
        }

        @objc private func keyboardDidShow(_ notification: Notification) {
            guard notification.userInfo?[UIResponder.keyboardIsLocalUserInfoKey] as? Bool != false else { return }
            // Short or floating keyboards can settle without reaching the full expansion distance.
            keyboardPresentation = .shown
        }

        override func resignFirstResponder() -> Bool {
            let wasDismissing = dismissingKeyboard
            if isFirstResponder { dismissingKeyboard = true }
            let resigned = super.resignFirstResponder()
            if !resigned { dismissingKeyboard = wasDismissing }
            return resigned
        }

        override func caretRect(for position: UITextPosition) -> CGRect {
            hidesCaret ? .zero : super.caretRect(for: position)
        }

        var pasteAttachments: (([NSItemProvider]) -> Void)?
        var removeRecipient: (() -> Bool)?
        override func deleteBackward() {
            if isEditable, !voiceActive, markedTextRange == nil,
               selectedRange.location == 0, selectedRange.length == 0, removeRecipient?() == true { return }
            super.deleteBackward()
        }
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

        /// While the text fits, hold the resting offset even if TextKit rounds the height up.
        var overflows = false {
            didSet {
                guard overflows != oldValue else { return }
                showsVerticalScrollIndicator = overflows
                bounces = overflows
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
            let resized = previousSize != bounds.size
            previousSize = bounds.size
            if !overflows { holdRestingOffset() }
            else if isFirstResponder && (needsSelectionReveal || resized),
               let selection = selectedTextRange {
                needsSelectionReveal = false
                scrollRectToVisible(super.caretRect(for: selection.end), animated: false)
            }
        }
        override func accessibilityPerformEscape() -> Bool { resignFirstResponder() }
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ComposerTextView
        weak var container: Container?
        var requestedFocus = false
        var updating = false
        var appliedCaret: UUID?
        init(_ parent: ComposerTextView) { self.parent = parent }
        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard !parent.voiceActive else { return false }
            if !text.isEmpty && textView.textAlignment == .center { textView.textAlignment = .natural }
            return true
        }
        func textViewDidChange(_ view: UITextView) {
            container?.editorDidChange()
            parent.text = view.text
        }
        func textViewDidChangeSelection(_ view: UITextView) {
            guard !updating else { return }
            parent.caretChanged?(view.selectedRange.location + view.selectedRange.length)
        }
        func textViewDidBeginEditing(_ textView: UITextView) {
            (textView as? Editor)?.restoreCaret()
            if !parent.focused { parent.focused = true }
        }
        func textViewDidEndEditing(_ textView: UITextView) { if parent.focused { parent.focused = false } }
    }
}
