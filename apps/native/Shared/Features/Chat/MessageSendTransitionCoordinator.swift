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
        let capturedAt: CFTimeInterval
        var started: CFTimeInterval?
        weak var destination: UITextView?
        weak var surface: UIView?
        var destinationAnchor = CGPoint.zero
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
                        sourceTextAnchor: textAnchor(in: editor), capturedAt: CACurrentMediaTime())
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
                current.destination?.alpha = 1
                view.alpha = 0
            }
            current.destination = view
        }
        current.destinationAnchor = textAnchor(in: view)
        flight = current
    }

    func bindSurface(_ view: UIView, id: String) {
        guard var current = flight, current.id == id, current.surface !== view else { return }
        UIView.performWithoutAnimation {
            current.surface?.alpha = 1
            view.alpha = 0
        }
        current.surface = view
        flight = current
    }

    func cancel() {
        displayLink?.invalidate()
        displayLink = nil
        UIView.performWithoutAnimation {
            flight?.destination?.alpha = 1
            flight?.surface?.alpha = 1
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
            return renderedRect(view, in: flight.window)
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
        let time = max(0, now - started)
        let end = CGPoint(x: rect.minX + flight.destinationAnchor.x - flight.sourceTextAnchor.x,
                          y: rect.minY + flight.destinationAnchor.y - flight.sourceTextAnchor.y)
        let progress = spring.value(target: 1.0, initialVelocity: 0, time: time) / endValue
        let dx = end.x - flight.sourceOrigin.x
        let dy = end.y - launchY
        let lift = min(12, abs(dx) * 0.065, max(0, -dy * 0.20))
        let origin = CGPoint(x: flight.sourceOrigin.x + dx * progress,
                             y: launchY + dy * progress - lift * 4 * progress * (1 - progress))
        // Crossfade only once the glyphs meet. A time-only fade can show two messages if the
        // destination is still moving with a large scroll or keyboard adjustment.
        let remaining = hypot(end.x - origin.x, end.y - origin.y)
        let arrival = ComposerInputLayout.morphProgress(at: (3 - remaining) / 3)
        UIView.performWithoutAnimation {
            flight.overlay.frame.origin = origin
            // Form the stationary bubble as the text enters it, on the same display tick.
            flight.surface?.alpha = ComposerInputLayout.morphProgress(at: (progress - 0.58) / 0.36)
            flight.overlay.alpha = 1 - arrival
            target.alpha = arrival
        }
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
