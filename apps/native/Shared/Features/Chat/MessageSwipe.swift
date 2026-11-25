import SwiftUI
import UIKit

struct MessageSwipe: ViewModifier {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var replyOffset: CGFloat = 0
    let reply: (() -> Void)?

    func body(content: Content) -> some View {
        content
            .contentShape(.rect)
            .offset(x: replyOffset)
            .background(alignment: .leading) {
                if replyOffset > 0 {
                    Image(systemName: "arrowshape.turn.up.left")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(theme.mutedForeground)
                        .opacity(min(1, replyOffset / 52))
                        .accessibilityHidden(true)
                }
            }
            .gesture(HorizontalMessagePan(canReply: reply != nil, update: drag))
            .accessibilityActions {
                if let reply { Button("Reply", action: reply) }
            }
            .sensoryFeedback(.selection, trigger: replyOffset >= 52) { _, armed in armed }
    }

    private func drag(_ state: UIGestureRecognizer.State, _ distance: CGFloat) {
        switch state {
        case .began, .changed:
            replyOffset = min(72, max(0, distance) * 0.8)
        case .ended, .cancelled, .failed:
            let shouldReply = state == .ended && distance * 0.8 >= 52
            withAnimation(reduceMotion ? nil : .smooth(duration: 0.2)) {
                replyOffset = 0
            }
            if shouldReply { reply?() }
        default: break
        }
    }
}

private struct HorizontalMessagePan: UIGestureRecognizerRepresentable {
    let canReply: Bool
    let update: (UIGestureRecognizer.State, CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let recognizer = UIPanGestureRecognizer()
        recognizer.maximumNumberOfTouches = 1
        recognizer.cancelsTouchesInView = false
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        recognizer.isEnabled = canReply
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        // Use stationary window coordinates while the message follows the finger.
        let distance = recognizer.translation(in: recognizer.view?.window).x
        update(recognizer.state, distance)
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let pan = gesture as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view?.window)
            return velocity.x > abs(velocity.y) * 1.5
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            var view = touch.view
            while let current = view {
                if let text = current as? UITextView, text.selectedRange.length > 0 { return false }
                if current === gestureRecognizer.view { break }
                view = current.superview
            }
            return true
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            guard other is UIPanGestureRecognizer else { return false }
            var view = other.view
            while let current = view {
                if let text = current as? UITextView { return text.selectedRange.length == 0 }
                view = current.superview
            }
            return false
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            // Give a rightward reply swipe first refusal without blocking vertical scrolling.
            guard let scroll = other.view as? UIScrollView, !(scroll is UITextView),
                  scroll.alwaysBounceVertical || scroll.contentSize.height > scroll.bounds.height else { return false }
            return other === scroll.panGestureRecognizer
        }
    }
}
