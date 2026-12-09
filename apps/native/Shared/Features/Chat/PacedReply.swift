import SwiftUI

/// A reply's text that flows in at a steady pace while it streams, each new stretch fading in.
/// Text that was never seen streaming shows at once.
struct PacedReply: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let text: String
    var lead = false
    let streaming: Bool
    @State private var pacer: StreamPacer?

    var body: some View {
        if let pacer, !reduceMotion, streaming || pacer.behind(text) {
            TimelineView(.animation(minimumInterval: StreamPacer.frame, paused: !pacer.behind(text))) { context in
                let now = context.date.timeIntervalSinceReferenceDate
                let shown = pacer.step(text, live: streaming, now: now)
                let visible = (text as NSString).substring(to: shown)
                MarkdownView(text: visible, lead: lead, streaming: true,
                             fades: pacer.reveals.map { StreamFade(start: $0.start, opacity: pacer.opacity(at: $0.start, now: now)) }
                                 .filter { $0.opacity < 1 })
            }
        } else {
            MarkdownView(text: text, lead: lead, streaming: streaming)
                .equatable()
                .onAppear { startIfStreaming() }
                .onChange(of: streaming) { startIfStreaming() }
        }
    }

    private func startIfStreaming() {
        guard streaming, pacer == nil, !reduceMotion else { return }
        pacer = StreamPacer(text: text, now: Date().timeIntervalSinceReferenceDate)
    }
}

/// Where a still-fading stretch of streamed text begins (UTF-16 offset) and how visible it is.
struct StreamFade: Equatable {
    let start: Int
    let opacity: Double
}
