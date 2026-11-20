import SwiftUI
import WebKit

extension EnvironmentValues {
    @Entry var companionMood = "idle"
    @Entry var companionMoves = false
}

struct CompanionView: View {
    @Environment(\.companionMood) private var sharedMood
    @Environment(\.companionMoves) private var moving
    @State private var rendererDrewFrame = false
    var working = false
    var waiting = false

    var body: some View {
        let mood = waiting || sharedMood == "waiting" ? "waiting" : working ? "working" : sharedMood
        ZStack {
            if !rendererDrewFrame {
                Image(mood == "waiting" ? "MarbleWaiting" : mood == "idle" ? "Marble" : "MarbleWorking")
                    .resizable()
                    .scaledToFit()
            }
            OrbCanvas(mood: mood, moving: moving) { rendered in
                if rendererDrewFrame != rendered { rendererDrewFrame = rendered }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Keep the transition clock alive while navigating between chat, sheets and Settings.
struct CompanionActivity: ViewModifier {
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    @AppStorage(PhoneAppearance.motion) private var motion = true
    @State private var shown: String?
    @State private var previous: Set<String>?
    @State private var completion: Date?
    private var raw: String { store.marbleWaiting ? "waiting" : store.marbleWorking ? "working" : "idle" }
    private var moving: Bool { !reduceMotion && motion && scene == .active }
    private var signatures: Set<String>? {
        guard store.phase == "Connected", !store.restoredSnapshot, store.state != nil else { return nil }
        return Set(store.tasks.filter { ["ready-to-test", "done", "shipped"].contains($0.state) && !$0.working }
            .map { "\($0.id)|\($0.state)|\($0.finishedAt ?? "")" })
    }
    private struct Signal: Equatable { let raw: String; let moving: Bool; let completion: Date? }

    func body(content: Content) -> some View {
        content
            .environment(\.companionMood, raw == "waiting" || !moving ? raw : shown ?? raw)
            .environment(\.companionMoves, moving)
            .onChange(of: signatures, initial: true) { _, next in
                if moving, let previous, let next, !next.isSubset(of: previous) { completion = .now }
                if let next { previous = (previous ?? []).union(next) }
            }
            .task(id: Signal(raw: raw, moving: moving, completion: completion)) {
                do {
                    if moving, raw == "idle", let completion, Date().timeIntervalSince(completion) < 90 {
                        shown = "settled"
                        try await Task.sleep(for: .milliseconds(2400))
                        self.completion = nil
                    } else if moving && shown != nil && shown != raw && raw != "waiting" {
                        let delay = raw == "working" ? (shown == "idle" ? 350 : 200) : (shown == "working" ? 900 : 250)
                        try await Task.sleep(for: .milliseconds(delay))
                    }
                    try Task.checkCancellation()
                    shown = raw
                    if !moving || raw == "waiting" { self.completion = nil }
                } catch {}
            }
    }
}

/// One local canvas with desktop's renderer. No navigation, host bridge, account or website data.
private struct OrbCanvas: UIViewRepresentable {
    let mood: String
    let moving: Bool
    let onRender: (Bool) -> Void
    private static let script: String? = Bundle.main.url(forResource: "orb", withExtension: "js", subdirectory: "HostPanels")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    final class Coordinator: NSObject, WKNavigationDelegate {
        var ready = false
        var mood = "idle", moving = false
        var renderGeneration = 0
        var onRender: (Bool) -> Void

        init(onRender: @escaping (Bool) -> Void) { self.onRender = onRender }

        func apply(_ web: WKWebView) {
            guard ready else { return }
            renderGeneration += 1
            let generation = renderGeneration
            web.callAsyncJavaScript("return TotOrb.update(mood, moving);",
                                    arguments: ["mood": mood, "moving": moving],
                                    in: nil, in: .defaultClient) { [weak self] result in
                guard let self, ready, renderGeneration == generation else { return }
                if case .success(let value) = result { onRender(value as? Bool == true) }
                else { onRender(false) }
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { ready = true; apply(webView) }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            ready = false
            renderGeneration += 1
            onRender(false)
            webView.reload()
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(onRender: onRender) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        if let script = Self.script {
            config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        }
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false; web.backgroundColor = .clear; web.scrollView.backgroundColor = .clear
        web.scrollView.scrollsToTop = false; web.scrollView.isScrollEnabled = false; web.isUserInteractionEnabled = false
        web.navigationDelegate = context.coordinator
        web.loadHTMLString("""
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
        <style>*{margin:0;padding:0}canvas{display:block;width:100vw;height:100vw}</style><canvas></canvas>
        """, baseURL: nil)
        return web
    }
    func updateUIView(_ web: WKWebView, context: Context) {
        let current = context.coordinator
        current.onRender = onRender
        guard current.mood != mood || current.moving != moving else { return }
        current.mood = mood; current.moving = moving; current.apply(web)
    }
    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.ready = false; web.navigationDelegate = nil; web.stopLoading()
        web.configuration.userContentController.removeAllUserScripts()
        web.loadHTMLString("", baseURL: nil)
    }
}
