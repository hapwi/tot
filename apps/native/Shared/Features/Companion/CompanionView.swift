import SwiftUI
import WebKit

struct CompanionView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    var working = false
    var waiting = false
    @State private var shown = "idle"
    @State private var previous: Set<String>?
    @State private var completion: Date?
    private var raw: String { waiting || store.marbleWaiting ? "waiting" : working || store.marbleWorking ? "working" : "idle" }
    private var moving: Bool { !reduceMotion && store.state?.preferences.motion != false && scene == .active }
    private var signatures: Set<String>? {
        guard store.phase == "Connected", !store.restoredSnapshot, store.state != nil else { return nil }
        return Set(store.tasks.filter { ["ready-to-test", "done", "shipped"].contains($0.state) && !$0.working }
            .map { "\($0.id)|\($0.state)|\($0.finishedAt ?? "")" })
    }
    private struct Signal: Equatable { let raw: String; let moving: Bool; let completion: Date? }

    var body: some View {
        OrbCanvas(mood: raw == "waiting" ? "waiting" : moving ? shown : raw, moving: moving)
            .allowsHitTesting(false).accessibilityHidden(true)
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
                    } else if moving && shown != raw && raw != "waiting" {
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
    private static let script: String? = Bundle.main.url(forResource: "orb", withExtension: "js", subdirectory: "HostPanels")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    final class Coordinator: NSObject, WKNavigationDelegate {
        var ready = false
        var mood = "idle", moving = false
        func apply(_ web: WKWebView) {
            guard ready else { return }
            web.callAsyncJavaScript("TotOrb.update(mood, moving)", arguments: ["mood": mood, "moving": moving],
                                    in: nil, in: .defaultClient, completionHandler: nil)
        }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { ready = true; apply(webView) }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { ready = false; webView.reload() }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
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
        guard current.mood != mood || current.moving != moving else { return }
        current.mood = mood; current.moving = moving; current.apply(web)
    }
    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.ready = false; web.navigationDelegate = nil; web.stopLoading()
        web.configuration.userContentController.removeAllUserScripts()
        web.loadHTMLString("", baseURL: nil)
    }
}
