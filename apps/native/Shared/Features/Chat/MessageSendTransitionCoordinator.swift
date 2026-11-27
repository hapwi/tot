import SwiftUI
import UIKit

/// Keeps the moving glyphs out of both the keyboard-driven composer and the scrolling transcript.
@MainActor
final class MessageSendTransitionCoordinator: NSObject {
    private struct Flight {
        let id: String
        let window: UIWindow
        let overlay: UIView
        let sourceOrigin: CGPoint
        let sourceTextAnchor: CGPoint
        let sourceFontSize: CGFloat
        let capturedAt: CFTimeInterval
        var started: CFTimeInterval?
        weak var destination: UITextView?
        weak var surface: UIView?
        var destinationAnchor = CGPoint.zero
        var destinationSize = CGSize.zero
        var fontRatio: CGFloat = 1
    }

    weak var editor: UITextView?
    private var flight: Flight?
    private var displayLink: CADisplayLink?
    private let spring = Spring(duration: ComposerMotion.sendDuration, bounce: 0)
    private lazy var endValue = spring.value(target: 1.0, initialVelocity: 0, time: ComposerMotion.sendDuration)

    /// Copies the live text layout, including scrolling, without the caret or selection chrome.
    func begin(id: String) -> Bool {
        cancel()
        guard let editor, let window = editor.window, !editor.bounds.isEmpty, editor.markedTextRange == nil,
              let text = editor.attributedText, text.length > 0,
              !UIAccessibility.isReduceMotionEnabled else { return false }

        let frame = renderedRect(editor, in: window)
        guard frame.intersects(window.bounds), frame.width > 0, frame.height > 0 else { return false }
        let copy = UITextView(usingTextLayoutManager: editor.textLayoutManager != nil)
        copy.frame = CGRect(origin: .zero, size: editor.bounds.size)
        copy.isEditable = false
        copy.isSelectable = false
        copy.isUserInteractionEnabled = false
        copy.isAccessibilityElement = false
        copy.backgroundColor = .clear
        copy.contentInsetAdjustmentBehavior = .never
        copy.textContainerInset = editor.textContainerInset
        copy.textContainer.lineFragmentPadding = editor.textContainer.lineFragmentPadding
        copy.textContainer.lineBreakMode = editor.textContainer.lineBreakMode
        copy.textAlignment = editor.textAlignment
        copy.semanticContentAttribute = editor.semanticContentAttribute
        copy.attributedText = text
        copy.showsVerticalScrollIndicator = false
        copy.showsHorizontalScrollIndicator = false

        let overlay = UIView(frame: CGRect(origin: frame.origin, size: editor.bounds.size))
        overlay.isUserInteractionEnabled = false
        overlay.accessibilityElementsHidden = true
        overlay.clipsToBounds = true
        overlay.addSubview(copy)
        window.addSubview(overlay)
        copy.layoutIfNeeded()
        copy.contentOffset = editor.contentOffset

        flight = Flight(id: id, window: window, overlay: overlay, sourceOrigin: frame.origin,
                        sourceTextAnchor: textAnchor(in: editor), sourceFontSize: editor.font?.pointSize ?? 16,
                        capturedAt: CACurrentMediaTime())
        let link = CADisplayLink(target: self, selector: #selector(step(_:)))
        let maxRate = Float(window.windowScene?.screen.maximumFramesPerSecond ?? 60)
        link.preferredFrameRateRange = CAFrameRateRange(minimum: min(60, maxRate), maximum: maxRate, preferred: maxRate)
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
        current.destinationAnchor = textAnchor(in: view)
        current.destinationSize = view.bounds.size
        if let text = view.attributedText, text.length > 0,
           let font = text.attribute(.font, at: 0, effectiveRange: nil) as? UIFont {
            current.fontRatio = font.pointSize / current.sourceFontSize
        }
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
            flight?.overlay.removeFromSuperview()
        }
        flight = nil
    }

    @objc private func step(_ link: CADisplayLink) {
        guard var flight else { cancel(); return }
        let now = link.targetTimestamp
        guard flight.window.windowScene?.activationState == .foregroundActive,
              now - (flight.started ?? flight.capturedAt) < (flight.started == nil ? 0.26 : ComposerMotion.sendDuration) else {
            cancel()
            return
        }
        // Start lifting the actual glyphs on the first display tick, even while the list
        // is still laying out or scrolling the optimistic message into view.
        let elapsed = max(0, now - flight.capturedAt)
        let departure = 14 * -expm1(-elapsed * 18)
        let launchY = flight.sourceOrigin.y - departure
        let target = flight.destination
        let rect = target.flatMap { view -> CGRect? in
            guard view.window === flight.window, !view.bounds.isEmpty else { return nil }
            // Ignore our additive translation on the text itself, but include the live scroll position.
            guard let parent = view.superview else { return nil }
            let parentLayer = parent.layer.presentation() ?? parent.layer
            let windowLayer = flight.window.layer.presentation() ?? flight.window.layer
            return parentLayer.convert(view.frame, to: windowLayer)
        }
        guard let target, let rect, flight.started != nil || rect.intersects(flight.window.bounds) else {
            if flight.started == nil { flight.overlay.frame.origin.y = launchY }
            return
        }
        let started = flight.started ?? max(flight.capturedAt, link.timestamp)
        if flight.started == nil {
            flight.started = started
            self.flight = flight
        }
        if flight.destinationSize != target.bounds.size {
            flight.destinationAnchor = textAnchor(in: target)
            flight.destinationSize = target.bounds.size
            self.flight = flight
        }
        let time = max(0, now - started)
        let end = CGPoint(x: rect.minX + flight.destinationAnchor.x - flight.sourceTextAnchor.x,
                          y: rect.minY + flight.destinationAnchor.y - flight.sourceTextAnchor.y)
        let progress = spring.value(target: 1.0, initialVelocity: 0, time: time) / endValue
        let dx = end.x - flight.sourceOrigin.x
        let dy = end.y - launchY
        let lift = min(12, abs(dx) * 0.065, max(0, -dy * 0.20))
        let origin = CGPoint(x: flight.sourceOrigin.x + dx * progress,
                             y: launchY + dy * progress - lift * 4 * progress * (1 - progress))
        let offset = CGPoint(x: origin.x - end.x, y: origin.y - end.y)
        let formation = ComposerInputLayout.morphProgress(at: (progress - 0.50) / 0.40)
        UIView.performWithoutAnimation {
            // The surface follows the glyph baseline from its first visible frame.
            if let surface = flight.surface {
                Self.place(surface, offset: offset)
                surface.alpha = formation
            }
            if progress < 0.70 {
                let overlay = flight.overlay
                let viewport = flight.window.bounds.inset(by: flight.window.safeAreaInsets)
                let fontScale = 1 + (flight.fontRatio - 1) * ComposerInputLayout.morphProgress(at: progress / 0.70)
                let scale = min(fontScale, viewport.width / overlay.bounds.width)
                let anchor = flight.sourceTextAnchor
                // The composer copy is wider than the bubble it heads toward.
                let halfWidth = overlay.bounds.width * scale / 2
                let proposedX = origin.x + anchor.x + (overlay.bounds.midX - anchor.x) * scale
                let centerX = min(max(proposedX, viewport.minX + halfWidth), viewport.maxX - halfWidth)
                overlay.transform = CGAffineTransform(scaleX: scale, y: scale)
                overlay.center = CGPoint(x: centerX,
                                         y: origin.y + anchor.y + (overlay.bounds.midY - anchor.y) * scale)
            } else {
                // Switch glyphs in one transaction. The final text and surface travel the
                // rest of the way together, already using the transcript's real layout.
                Self.place(target, offset: offset)
                target.alpha = 1
                flight.overlay.isHidden = true
            }
        }
    }

    // A presentation-only offset leaves SwiftUI's layout and the measured landing frame intact.
    private static let landingKey = "tot.send.landing"
    private static func place(_ view: UIView, offset: CGPoint) {
        let shift = CABasicAnimation(keyPath: "position")
        shift.isAdditive = true
        shift.fromValue = NSValue(cgPoint: offset)
        shift.toValue = shift.fromValue
        shift.duration = ComposerMotion.sendDuration
        view.layer.add(shift, forKey: landingKey)
    }

    private static func restore(_ view: UIView?) {
        view?.layer.removeAnimation(forKey: landingKey)
        view?.alpha = 1
    }

    private func renderedRect(_ view: UIView, in window: UIWindow) -> CGRect {
        if let viewLayer = view.layer.presentation(), let windowLayer = window.layer.presentation() {
            return viewLayer.convert(viewLayer.bounds, to: windowLayer)
        }
        return view.convert(view.bounds, to: window)
    }

    /// The caret supplies the TextKit line origin. Match baselines without scaling either font.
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
