import SwiftUI
import UIKit

/// Sends read as one object: a bubble condenses out of the composer around the typed text and
/// springs into the new message's slot. The text cross-fades to the bubble's exact layout early,
/// while the bubble is moving fastest, so the landing is pixel-identical and nothing swaps late.
@MainActor
final class MessageSendTransitionCoordinator: NSObject {
    private struct Flight {
        let id: String
        let window: UIWindow
        /// The travelling bubble: its frame, corner radius and fill animate; the text rides inside.
        let bubble: UIView
        let source: UITextView
        /// Source glyph box in window coordinates, and the bubble rect that would wrap it.
        let sourceGlyphs: CGRect
        let sourceBubble: CGRect
        let capturedAt: CFTimeInterval
        var target: UITextView?
        weak var destination: UITextView?
        weak var surface: UIView?
    }

    /// The bubble's own padding around its text (MessageView: 16 horizontal, 12 vertical).
    private static let padding = UIEdgeInsets(top: 12, left: 16, bottom: 12, right: 16)
    private static let startRadius: CGFloat = 20
    private static let endRadius: CGFloat = 12

    weak var editor: UITextView?
    private var flight: Flight?
    private var displayLink: CADisplayLink?
    private let spring = Spring(duration: ComposerMotion.flightDuration, bounce: ComposerMotion.flightBounce)
    private lazy var settledValue = spring.value(target: 1.0, initialVelocity: 0, time: ComposerMotion.flightDuration * 2)

    func isFlying(id: String) -> Bool { flight?.id == id }

    /// Copies the live text layout, including scrolling, without the caret or selection chrome.
    func begin(id: String) -> Bool {
        cancel()
        guard let editor, let window = editor.window, !editor.bounds.isEmpty, editor.markedTextRange == nil,
              let text = editor.attributedText, text.length > 0,
              !UIAccessibility.isReduceMotionEnabled else { return false }

        let frame = renderedRect(editor, in: window)
        guard frame.intersects(window.bounds), frame.width > 0, frame.height > 0 else { return false }

        let anchor = textAnchor(in: editor)
        let font = (text.attribute(.font, at: 0, effectiveRange: nil) as? UIFont) ?? editor.font
            ?? UIFont.preferredFont(forTextStyle: .body)
        let layoutWidth = max(1, editor.bounds.width - editor.textContainerInset.left - editor.textContainerInset.right
            - editor.textContainer.lineFragmentPadding * 2)
        let used = text.boundingRect(with: CGSize(width: layoutWidth, height: .greatestFiniteMagnitude),
                                     options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
        // Only the visible part of a long, scrolled draft is carried; the rest arrives with the bubble.
        let glyphs = CGRect(x: frame.minX + anchor.x, y: frame.minY + anchor.y - font.ascender,
                            width: ceil(used.width), height: min(ceil(used.height), editor.bounds.height))
        let sourceBubble = glyphs.inset(by: UIEdgeInsets(top: -Self.padding.top, left: -Self.padding.left,
                                                         bottom: -Self.padding.bottom, right: -Self.padding.right))

        let source = UITextView(usingTextLayoutManager: editor.textLayoutManager != nil)
        Self.configureCopy(source)
        source.frame = CGRect(origin: .zero, size: editor.bounds.size)
        source.textContainerInset = editor.textContainerInset
        source.textContainer.lineFragmentPadding = editor.textContainer.lineFragmentPadding
        source.textContainer.lineBreakMode = editor.textContainer.lineBreakMode
        source.textAlignment = editor.textAlignment
        source.semanticContentAttribute = editor.semanticContentAttribute
        source.attributedText = text

        let bubble = UIView(frame: sourceBubble)
        bubble.isUserInteractionEnabled = false
        bubble.accessibilityElementsHidden = true
        bubble.clipsToBounds = true
        bubble.layer.cornerCurve = .continuous
        bubble.layer.cornerRadius = Self.startRadius
        bubble.backgroundColor = .clear
        bubble.addSubview(source)
        // Keep the source glyphs exactly where they were on screen for the first frame.
        source.frame.origin = CGPoint(x: frame.minX - sourceBubble.minX, y: frame.minY - sourceBubble.minY)
        window.addSubview(bubble)
        source.layoutIfNeeded()
        source.contentOffset = editor.contentOffset

        flight = Flight(id: id, window: window, bubble: bubble, source: source, sourceGlyphs: glyphs,
                        sourceBubble: sourceBubble, capturedAt: CACurrentMediaTime())
        let link = CADisplayLink(target: self, selector: #selector(step(_:)))
        let maxRate = Float(window.windowScene?.screen.maximumFramesPerSecond ?? 60)
        link.preferredFrameRateRange = CAFrameRateRange(minimum: min(80, maxRate), maximum: maxRate, preferred: maxRate)
        link.add(to: .main, forMode: .common)
        displayLink = link
        return true
    }

    func bindDestination(_ view: UITextView, id: String) {
        guard var current = flight, current.id == id else { return }
        if current.destination !== view {
            UIView.performWithoutAnimation {
                Self.restore(current.destination)
                view.alpha = 0
            }
            current.destination = view
        }
        // The landing copy uses the transcript's own attributes and width, so it matches exactly.
        let target = current.target ?? {
            let copy = UITextView(usingTextLayoutManager: view.textLayoutManager != nil)
            Self.configureCopy(copy)
            copy.alpha = 0
            current.bubble.addSubview(copy)
            return copy
        }()
        target.textContainerInset = view.textContainerInset
        target.textContainer.lineFragmentPadding = view.textContainer.lineFragmentPadding
        target.textContainer.lineBreakMode = view.textContainer.lineBreakMode
        if target.attributedText != view.attributedText { target.attributedText = view.attributedText }
        if !view.bounds.isEmpty { target.bounds.size = view.bounds.size }
        current.target = target
        flight = current
    }

    func bindSurface(_ view: UIView, id: String) {
        guard var current = flight, current.id == id, current.surface !== view else { return }
        UIView.performWithoutAnimation {
            Self.restore(current.surface)
            view.alpha = 0
        }
        current.surface = view
        flight = current
    }

    func cancel() {
        displayLink?.invalidate()
        displayLink = nil
        UIView.performWithoutAnimation {
            Self.restore(flight?.destination)
            Self.restore(flight?.surface)
            flight?.bubble.removeFromSuperview()
        }
        flight = nil
    }

    @objc private func step(_ link: CADisplayLink) {
        guard let flight else { cancel(); return }
        let now = link.targetTimestamp
        let time = max(0, now - flight.capturedAt)
        guard flight.window.windowScene?.activationState == .foregroundActive,
              time < ComposerMotion.flightDuration + 0.4 else {
            cancel()
            return
        }

        // Live landing rects, including the transcript's own scroll, read from what is on screen.
        let surfaceRect = flight.surface.flatMap { presented($0, in: flight.window) }
        let textRect = flight.destination.flatMap { presented($0, in: flight.window) }
        let landing: CGRect
        if let surfaceRect, surfaceRect.width > 0 {
            landing = surfaceRect
        } else {
            // Until the message lays out (usually a frame or two), head up and to the trailing edge.
            let viewport = flight.window.bounds.inset(by: flight.window.safeAreaInsets)
            landing = CGRect(x: viewport.maxX - 16 - flight.sourceBubble.width,
                             y: flight.sourceBubble.minY - flight.sourceBubble.height - 24,
                             width: flight.sourceBubble.width, height: flight.sourceBubble.height)
        }

        let raw = spring.value(target: 1.0, initialVelocity: 0, time: time) / settledValue
        let p = CGFloat(raw)
        // Land only once the spring has come to rest on the real bubble, so the reveal is invisible.
        let atRest = abs(raw - 1) < 0.003 || time >= ComposerMotion.flightDuration + 0.25
        if time >= ComposerMotion.flightDuration * 0.8, atRest, surfaceRect != nil, textRect != nil {
            land()
            return
        }

        let lerp = { (a: CGFloat, b: CGFloat) in a + (b - a) * p }
        // A gentle arc: the bubble leaves upward a little before it travels sideways.
        let arc = min(14, abs(landing.midX - flight.sourceBubble.midX) * 0.06) * 4 * p * (1 - p)
        let frame = CGRect(x: lerp(flight.sourceBubble.minX, landing.minX),
                           y: lerp(flight.sourceBubble.minY, landing.minY) - arc,
                           width: max(1, lerp(flight.sourceBubble.width, landing.width)),
                           height: max(1, lerp(flight.sourceBubble.height, landing.height)))
        let fill = ComposerInputLayout.morphProgress(at: p / 0.35)
        let swap = ComposerInputLayout.morphProgress(at: (p - 0.04) / 0.30)

        UIView.performWithoutAnimation {
            let bubble = flight.bubble
            bubble.frame = frame
            bubble.layer.cornerRadius = lerp(Self.startRadius, Self.endRadius)
            if let color = flight.surface?.backgroundColor {
                bubble.backgroundColor = color.withAlphaComponent(color.cgColor.alpha * fill)
            }

            // The bubble was built as the source glyph box plus its own padding, so both text
            // copies already sit at the padding offset and simply ride inside the moving bubble.
            if let target = flight.target {
                if let textRect, let surfaceRect {
                    target.frame = CGRect(x: textRect.minX - surfaceRect.minX, y: textRect.minY - surfaceRect.minY,
                                          width: textRect.width, height: textRect.height)
                } else {
                    target.frame.origin = CGPoint(x: Self.padding.left, y: Self.padding.top)
                }
                target.alpha = swap
                flight.source.alpha = 1 - swap
            }
        }
    }

    /// The travelling bubble now matches the real one exactly; reveal the transcript in one transaction.
    private func land() { cancel() }

    private static func configureCopy(_ copy: UITextView) {
        copy.isEditable = false
        copy.isSelectable = false
        copy.isScrollEnabled = false
        copy.isUserInteractionEnabled = false
        copy.isAccessibilityElement = false
        copy.backgroundColor = .clear
        copy.contentInsetAdjustmentBehavior = .never
        copy.showsVerticalScrollIndicator = false
        copy.showsHorizontalScrollIndicator = false
    }

    private static func restore(_ view: UIView?) {
        view?.alpha = 1
    }

    /// Where the view is drawn right now, including in-flight list scrolling.
    private func presented(_ view: UIView, in window: UIWindow) -> CGRect? {
        guard view.window === window, !view.bounds.isEmpty, let parent = view.superview else { return nil }
        let parentLayer = parent.layer.presentation() ?? parent.layer
        let windowLayer = window.layer.presentation() ?? window.layer
        return parentLayer.convert(view.frame, to: windowLayer)
    }

    private func renderedRect(_ view: UIView, in window: UIWindow) -> CGRect {
        if let viewLayer = view.layer.presentation(), let windowLayer = window.layer.presentation() {
            return viewLayer.convert(viewLayer.bounds, to: windowLayer)
        }
        return view.convert(view.bounds, to: window)
    }

    /// The caret supplies the TextKit line origin and first baseline, including the editor's scroll.
    private func textAnchor(in view: UITextView) -> CGPoint {
        let line = view.caretRect(for: view.beginningOfDocument)
        let renderedFont = view.attributedText.flatMap { text in
            text.length > 0 ? text.attribute(.font, at: 0, effectiveRange: nil) as? UIFont : nil
        }
        let font = renderedFont ?? view.font ?? UIFont.preferredFont(forTextStyle: .body)
        let fallbackX = view.textContainerInset.left + view.textContainer.lineFragmentPadding
        let fallbackY = view.textContainerInset.top + font.ascender
        guard !line.isNull, !line.isInfinite, line.height > 0,
              line.maxY > view.bounds.minY else { return CGPoint(x: fallbackX, y: fallbackY) }
        return CGPoint(x: line.minX - view.bounds.minX,
                       y: line.midY - font.lineHeight / 2 + font.ascender - view.bounds.minY)
    }
}

/// Only a newly sent bubble needs a native surface driven by the flight's presentation clock.
struct SentBubbleSurface: UIViewRepresentable {
    let fill: Color
    let motion: MessageSendTransitionCoordinator
    let messageID: String

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.layer.cornerRadius = 12
        view.layer.cornerCurve = .continuous
        view.isUserInteractionEnabled = false
        view.accessibilityElementsHidden = true
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        view.backgroundColor = UIColor(fill)
        motion.bindSurface(view, id: messageID)
    }
}
