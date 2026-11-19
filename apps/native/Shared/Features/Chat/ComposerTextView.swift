import SwiftUI
import UIKit

/// A width-constrained native editor. TextKit wraps before measurement and enables vertical
/// scrolling only after the height cap; updating the draft never replaces the first responder.
struct ComposerTextView: UIViewRepresentable {
    @Environment(\.conversationTheme) private var theme
    @Binding var text: String
    @Binding var focused: Bool
    let editable: Bool
    let maximumLines: Int
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> Container {
        let container = Container()
        let view = container.editor
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
        view.textContainer.lineFragmentPadding = 5
        view.textContainer.widthTracksTextView = true
        view.textContainer.lineBreakMode = .byWordWrapping
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        view.keyboardDismissMode = .interactive
        view.alwaysBounceHorizontal = false
        view.alwaysBounceVertical = true
        view.isScrollEnabled = true
        view.adjustsFontForContentSizeCategory = true
        view.accessibilityLabel = "Message"
        view.accessibilityIdentifier = "tot.composer"
        return container
    }

    func updateUIView(_ container: Container, context: Context) {
        let view = container.editor
        container.alwaysBounceVertical = focused
        context.coordinator.parent = self
        let font = TotTypography.uiFont(.callout, size: 16)
        if view.font != font { view.font = font }
        view.typingAttributes[.kern] = -0.15
        view.textColor = UIColor(theme.foreground)
        view.isEditable = editable
        view.isSelectable = true
        if view.keyboardDismissMode != .interactive { view.keyboardDismissMode = .interactive }
        if view.alwaysBounceVertical != focused { view.alwaysBounceVertical = focused }
        view.bounces = focused || view.showsVerticalScrollIndicator
        if view.text != text {
            let selection = view.selectedRange
            view.text = text
            view.selectedRange = NSRange(location: min(selection.location, view.text.utf16.count), length: 0)
        }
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
        // UITextView's current bounds can still be the idle width. Measure its text container
        // at the proposed width explicitly so long words and pasted text cannot expand it.
        let storage = NSTextStorage(string: view.text ?? "", attributes: [.font: font, .kern: -0.15])
        let layout = NSLayoutManager()
        let container = NSTextContainer(size: CGSize(width: max(1, width), height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 5
        container.lineBreakMode = .byWordWrapping
        storage.addLayoutManager(layout); layout.addTextContainer(container)
        layout.ensureLayout(for: container)
        var measured = ceil(layout.usedRect(for: container).height) + 16
        if text.hasSuffix("\n") { measured += ceil(font.lineHeight) }
        let overflow = measured > cap + 1
        // Keep native pan handling available for keyboard dragging. Text has a vertical
        // scroll range and indicator only when it genuinely exceeds the height cap.
        if !view.isScrollEnabled { view.isScrollEnabled = true }
        view.showsVerticalScrollIndicator = overflow
        view.showsHorizontalScrollIndicator = false
        return CGSize(width: width, height: min(cap, max(minimum, measured)))
    }

    final class Container: UIScrollView {
        let editor = Editor()
        private weak var keyboardOwner: UIView?
        init() {
            super.init(frame: .zero)
            backgroundColor = .clear
            keyboardDismissMode = .interactive
            contentInsetAdjustmentBehavior = .never
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            alwaysBounceVertical = true
            addSubview(editor)
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window == nil { keyboardOwner?.keyboardLayoutGuide.keyboardDismissPadding = 0 }
            keyboardOwner = window?.rootViewController?.view
        }
        override func layoutSubviews() {
            super.layoutSubviews()
            keyboardOwner?.keyboardLayoutGuide.keyboardDismissPadding = editor.isFirstResponder ? bounds.height + 60 : 0
            editor.frame = CGRect(origin: .zero, size: bounds.size)
            if contentSize != bounds.size { contentSize = bounds.size }
        }
    }

    final class Editor: UITextView {
        var needsSelectionReveal = false
        private var previousSize = CGSize.zero
        // Adapted from T3 ComposerEditor layout: reveal the caret after the viewport has
        // actually resized, rather than scrolling against its previous collapsed bounds.
        override func layoutSubviews() {
            super.layoutSubviews()
            let resized = previousSize != bounds.size
            previousSize = bounds.size
            if isScrollEnabled && isFirstResponder && (needsSelectionReveal || resized),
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
        init(_ parent: ComposerTextView) { self.parent = parent }
        func textViewDidChange(_ view: UITextView) {
            parent.text = view.text
            view.invalidateIntrinsicContentSize()
            (view as? Editor)?.needsSelectionReveal = true
            view.setNeedsLayout()
        }
        func textViewDidBeginEditing(_ textView: UITextView) { if !parent.focused { parent.focused = true } }
        func textViewDidEndEditing(_ textView: UITextView) { if parent.focused { parent.focused = false } }
    }
}

/// Measure only the docked keyboard's overlap with the chat's actual viewport.
struct ChatKeyboardBoundary: UIViewRepresentable {
    @Binding var overlap: CGFloat

    func makeUIView(context: Context) -> Boundary {
        let view = Boundary()
        view.report = { value in overlap = value }
        return view
    }

    func updateUIView(_ view: Boundary, context: Context) {}

    final class Boundary: UIView {
        private let covered = UIView()
        private var published: CGFloat = 0
        var report: ((CGFloat) -> Void)?

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            accessibilityElementsHidden = true
            keyboardLayoutGuide.usesBottomSafeArea = false
            covered.translatesAutoresizingMaskIntoConstraints = false
            addSubview(covered)
            NSLayoutConstraint.activate([
                covered.topAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor),
                covered.bottomAnchor.constraint(equalTo: bottomAnchor),
                covered.leadingAnchor.constraint(equalTo: leadingAnchor),
                covered.widthAnchor.constraint(equalToConstant: 1),
            ])
            NotificationCenter.default.addObserver(self, selector: #selector(recheck),
                name: UIApplication.didBecomeActiveNotification, object: nil)
            NotificationCenter.default.addObserver(self, selector: #selector(recheck),
                name: UIResponder.keyboardDidHideNotification, object: nil)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

        @objc private func recheck() { setNeedsLayout() }

        override func layoutSubviews() {
            super.layoutSubviews()
            let intersection = bounds.intersection(covered.frame)
            let height = intersection.isNull ? 0 : intersection.height
            guard published != height else { return }
            published = height
            Task { @MainActor [weak self] in
                guard let self, window != nil, published == height else { return }
                report?(height)
            }
        }
    }
}
