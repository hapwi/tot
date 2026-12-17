import SwiftUI

/// A reply's text that flows in at a steady pace while it streams, each new stretch fading in.
/// Text that was never seen streaming shows at once.
struct PacedReply: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let messageID: String
    let text: String
    var lead = false
    let streaming: Bool
    @State private var pacer: StreamPacer?
    @State private var revealFinished = false

    var body: some View {
        let now = Date().timeIntervalSinceReferenceDate
        if let pacer, !reduceMotion, streaming || (!revealFinished && pacer.revealPending(text, now: now)) {
            TimelineView(.animation(minimumInterval: StreamPacer.frame, paused: !pacer.revealPending(text, now: now))) { context in
                let now = context.date.timeIntervalSinceReferenceDate
                let shown = pacer.step(text, live: streaming, now: now)
                let visible = (text as NSString).substring(to: shown)
                let pending = streaming || pacer.revealPending(text, now: now)
                MarkdownView(text: visible, lead: lead, streaming: true,
                             fades: pacer.reveals.map { StreamFade(start: $0.start, opacity: pacer.opacity(at: $0.start, now: now)) }
                                 .filter { $0.opacity < 1 })
                    .preference(key: PendingReplyReveal.self, value: pending ? [messageID] : [])
                    .onChange(of: pending, initial: true) { _, pending in
                        revealFinished = !pending
                    }
            }
        } else {
            MarkdownView(text: text, lead: lead, streaming: streaming)
                .equatable()
                .preference(key: PendingReplyReveal.self, value: streaming ? [messageID] : [])
                .onAppear { startIfStreaming() }
                .onChange(of: streaming) { startIfStreaming() }
        }
    }

    private func startIfStreaming() {
        guard streaming, pacer == nil, !reduceMotion else { return }
        pacer = StreamPacer(text: text, now: Date().timeIntervalSinceReferenceDate)
    }
}

struct PendingReplyReveal: PreferenceKey {
    static let defaultValue: Set<String> = []
    static func reduce(value: inout Set<String>, nextValue: () -> Set<String>) {
        value.formUnion(nextValue())
    }
}

/// Where a still-fading stretch of streamed text begins (UTF-16 offset) and how visible it is.
struct StreamFade: Equatable {
    let start: Int
    let opacity: Double
}
