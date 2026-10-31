#if DEBUG
import SwiftUI

/// Isolated native layout fixture. It never reads credentials or contacts a host.
struct ViewportFixtureView: View {
    @Environment(TotStore.self) private var store
    @State private var activity = false
    @State private var sent: ChatMessage?
    @State private var cards = false
    @State private var working = false
    @State private var result = ProcessInfo.processInfo.environment["TOT_UI_RESULT_FIXTURE"] == "1"

    private var messages: [ChatMessage] {
        (0..<40).map {
            ChatMessage(id: "fixture-\($0)", role: "user", text: "History message \($0). A stable reading position in the native conversation.", work_id: nil, run_id: nil, created_at: "2026-10-31T10:00:00Z", photos: nil)
        } + (sent.map { [$0] } ?? []) + (cards ? [ChatMessage(id: "fixture-outcome", role: "assistant", text: "The native result is ready for review.", work_id: nil, run_id: nil, created_at: "2026-10-31T10:01:30Z", photos: nil)] : []) + (result ? [ChatMessage(id: "tot-fact:" + String(repeating: "a", count: 40), role: "assistant", text: "**Worker update** · Run completed · Viewport: Native cards\n\nNative thread cards are ready.\n\n**Handoff**\nPrivate fixture handoff\n_Reported by the worker._", work_id: nil, run_id: nil, created_at: "2026-10-31T10:02:00Z", photos: nil)] : [])
    }

    var body: some View {
        NavigationStack {
            ConversationView()
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Activity") { activity.toggle(); update() }
                    }
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        Button("Short") { insert("See") }
                        Button("Long") { insert(String(repeating: "Long messages wrap naturally. ", count: 24)) }
                        Button("Ack") { sent?.localEcho = false; update() }
                    }
                    ToolbarItemGroup(placement: .bottomBar) {
                        Button("Cards") { cards.toggle(); update() }
                        Button("Working") { working.toggle(); store.setViewportFixtureWorking(working) }
                    }
                }
        }
        .onAppear { update() }
    }

    private func insert(_ text: String) {
        sent = ChatMessage(id: "fixture-sent", role: "user", text: text, work_id: nil, run_id: nil, created_at: "2026-10-31T10:01:00Z", photos: nil, localEcho: true)
        update()
    }

    private func update() { store.installViewportFixture(messages, activity: activity, cards: cards) }
}

struct ReconnectionFixtureView: View {
    @Environment(TotStore.self) private var store

    var body: some View {
        RootView()
            .overlay(alignment: .bottom) {
                Button("Restore fixture host") { store.finishViewportReconnectFixture() }.padding()
            }
    }
}

struct BrowserFixtureView: View {
    @State private var open = true
    @State private var browser = BrowserModel()

    var body: some View {
        Text("Browser closed")
            .fullScreenCover(isPresented: $open) { BrowserView(model: browser) }
    }
}

struct BrowserScrollProbe: Hashable {
    let x: CGFloat
    let description: String
    init(_ geometry: ScrollGeometry) {
        x = geometry.contentOffset.x
        description = "x=\(x),content=\(geometry.contentSize),container=\(geometry.containerSize),insets=\(geometry.contentInsets)"
    }
}

enum BrowserViewportProbe {
    static let script = #"""
    return JSON.stringify({url: location.href, userAgent: navigator.userAgent,
      platform: navigator.platform, touchPoints: navigator.maxTouchPoints,
      screenWidth: screen.width, screenHeight: screen.height, pixelRatio: devicePixelRatio,
      innerWidth, innerHeight, documentWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      viewportMeta: document.querySelector('meta[name="viewport"]')?.content ?? null,
      visualWidth: visualViewport?.width, visualHeight: visualViewport?.height,
      scale: visualViewport?.scale, offsetTop: visualViewport?.offsetTop});
    """#
}
#endif
