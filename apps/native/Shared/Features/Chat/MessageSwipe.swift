import SwiftUI
import UIKit

@MainActor @Observable
final class TranscriptTimestamps {
    var reveal: CGFloat = 0
}

/// A sent row can have recipient and quote context above its bubble. Use the bubble's midpoint.
struct MessageTimestampAnchor: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}

struct MessageSwipe: ViewModifier {
    @Environment(TranscriptTimestamps.self) private var times: TranscriptTimestamps?
    @Environment(\.conversationTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .caption2) private var gutter: CGFloat = 56
    /// Sent bubbles already have leading clearance. Full-width replies must stay put.
    var leadingClearance: CGFloat = 0
    @State private var replyOffset: CGFloat = 0
    @State private var ownsReveal = false
    let createdAt: String
    var reply: (() -> Void)?

    func body(content: Content) -> some View {
        let reveal = times?.reveal ?? 0
        let date = NativeTimestampParser.parse(createdAt)
        content
            .contentShape(.rect)
            // Drawing only: changing the measured width rewraps text and displaces the scroll anchor.
            .offset(x: replyOffset - min(gutter, leadingClearance) * reveal)
            .background(alignment: .leading) {
                if replyOffset > 0 {
                    Image(systemName: "arrowshape.turn.up.left")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(theme.mutedForeground)
                        .opacity(min(1, replyOffset / 52))
                        .accessibilityHidden(true)
                }
            }
            .overlayPreferenceValue(MessageTimestampAnchor.self) { anchor in
                if reveal > 0, let date {
                    GeometryReader { geometry in
                        Text(date, format: .dateTime.hour().minute())
                            .font(.tot(.caption2)).monospacedDigit()
                            .foregroundStyle(theme.mutedForeground)
                            .lineLimit(1)
                            .frame(width: gutter).frame(minHeight: 22)
                            .background {
                                if leadingClearance < gutter {
                                    Capsule().fill(theme.background.opacity(0.96))
                                }
                            }
                            .opacity(reveal)
                            .position(
                                x: geometry.size.width + gutter * (0.5 - reveal),
                                y: anchor.map { geometry[$0].midY } ?? geometry.size.height / 2
                            )
                    }
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
            .gesture(HorizontalMessagePan(canReply: reply != nil, canRevealTimes: times != nil, update: drag))
            .accessibilityValue(date?.formatted(.dateTime.hour().minute()) ?? "")
            .accessibilityActions {
                if let reply { Button("Reply", action: reply) }
            }
            .sensoryFeedback(.selection, trigger: replyOffset >= 52) { _, armed in armed }
            .onDisappear {
                if ownsReveal { times?.reveal = 0 }
            }
    }

    private func drag(_ state: UIGestureRecognizer.State, _ distance: CGFloat) {
        switch state {
        case .began, .changed:
            if distance < 0 || ownsReveal {
                ownsReveal = true
                times?.reveal = min(1, max(0, -distance / gutter))
            } else if reply != nil {
                replyOffset = min(72, distance * 0.8)
            }
        case .ended, .cancelled, .failed:
            let shouldReply = state == .ended && replyOffset >= 52
            withAnimation(reduceMotion ? nil : .smooth(duration: 0.2)) {
                if ownsReveal { times?.reveal = 0 }
                replyOffset = 0
            }
            ownsReveal = false
            if shouldReply { reply?() }
        default: break
        }
    }
}

private struct HorizontalMessagePan: UIGestureRecognizerRepresentable {
    let canReply: Bool
    let canRevealTimes: Bool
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
        context.coordinator.canReply = canReply
        context.coordinator.canRevealTimes = canRevealTimes
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        // Use stationary window coordinates while the message follows the finger.
        let distance = recognizer.translation(in: recognizer.view?.window).x
        let direction = context.coordinator.direction
        update(recognizer.state, direction * max(0, distance * direction))
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var canReply = false
        var canRevealTimes = false
        var direction: CGFloat = 0

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let pan = gesture as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view?.window)
            guard abs(velocity.x) > abs(velocity.y) * 1.5 else { return false }
            direction = velocity.x < 0 ? -1 : 1
            return direction < 0 ? canRevealTimes : canReply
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
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            // Give the horizontal recognizer first refusal. A vertical pan fails our velocity
            // check immediately; a timestamp swipe will not also drag the transcript upward.
            guard let scroll = other.view as? UIScrollView, !(scroll is UITextView),
                  scroll.alwaysBounceVertical || scroll.contentSize.height > scroll.bounds.height else { return false }
            return other === scroll.panGestureRecognizer
        }
    }
}
