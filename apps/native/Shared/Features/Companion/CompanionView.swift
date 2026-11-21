import SwiftUI
import WebKit

extension EnvironmentValues {
    @Entry var companionMood = "idle"
    @Entry var companionMoves = false
}

struct CompanionView: View {
    @Environment(\.companionMood) private var sharedMood
    @Environment(\.companionMoves) private var moving
    var working = false
    var waiting = false
    var highDefinition = false

    var body: some View {
        let mood = waiting || sharedMood == "waiting" ? "waiting" : working ? "working" : sharedMood
        OrbCanvas(mood: mood, moving: moving, highDefinition: highDefinition)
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
    private var signatures: Set<String>? { store.marbleFinishedRuns }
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
    let highDefinition: Bool
    private static let script: String? = Bundle.main.url(forResource: "orb", withExtension: "js", subdirectory: "HostPanels")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    private static let html = """
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
    <style>html,body{width:100%;height:100%;margin:0}canvas{display:block;width:100%;height:100%}</style>
    <canvas></canvas>
    """

    final class Coordinator: NSObject, WKNavigationDelegate {
        let highDefinition: Bool
        var ready = false
        var mood = "idle", moving = false

        init(highDefinition: Bool) { self.highDefinition = highDefinition }

        func apply(_ web: WKWebView) {
            guard ready else { return }
            web.callAsyncJavaScript("TotOrb.update(mood, moving, highDefinition);",
                                    arguments: ["mood": mood, "moving": moving, "highDefinition": highDefinition],
                                    in: nil, in: .defaultClient, completionHandler: nil)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            ready = true
            apply(webView)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            ready = false
            webView.loadHTMLString(OrbCanvas.html, baseURL: nil)
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(highDefinition: highDefinition) }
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
        web.loadHTMLString(Self.html, baseURL: nil)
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
