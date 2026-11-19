import SwiftUI
import WebKit

struct HostPanelView: View {
    @Environment(TotStore.self) private var store
    @State private var browser = BrowserModel()
    @State private var showBrowser = false
    @Environment(\.dismiss) private var dismiss
    private struct Destination: Hashable { let page: HostPanel; let item: String? }
    @State private var next: Destination?
    @State private var failure: String?
    @State private var attempt = 0
    let panel: HostPanel
    var taskID: String? = nil

    var body: some View {
        Group {
            if let failure {
                ContentUnavailableView {
                    Label("Couldn’t open \(panel.title)", systemImage: "exclamationmark.circle")
                } description: { Text(failure) } actions: {
                    Button("Try again") { self.failure = nil; attempt += 1 }
                }
            } else if let api = store.api, store.state != nil, !store.restoredSnapshot {
                PanelWebView(panel: panel, taskID: taskID, api: api, revision: store.state?.rev,
                             proof: store.showProof, compose: store.insertPanelDraft, navigate: { target in
                                 let parts = target.split(separator: "/", maxSplits: 1)
                                 if let first = parts.first, let page = HostPanel(rawValue: String(first)) {
                                     next = Destination(page: page, item: parts.dropFirst().first.map(String.init))
                                 } else { dismiss() }
                             },
                             openLink: { browser.open($0.absoluteString); showBrowser = true }, failed: { failure = $0 })
                    .id("\(api.record.deviceId)-\(attempt)")
            } else {
                ContentUnavailableView("Host unavailable", systemImage: "network.slash",
                                       description: Text("Reconnect to open \(panel.title)."))
            }
        }
        .fullScreenCover(isPresented: $showBrowser) { BrowserView(model: browser) }
        .preference(key: FullHeightDetail.self, value: true)
        .navigationTitle(panel.title).navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $next) { HostPanelView(panel: $0.page, taskID: $0.item) }
    }
}

private struct PanelWebView: UIViewRepresentable {
    let panel: HostPanel
    let taskID: String?
    let api: BackendClient
    let revision: Int64?
    let proof: (String) async throws -> Void
    let compose: (String) throws -> Void
    let navigate: (String) -> Void
    let openLink: (URL) -> Void
    let failed: (String) -> Void

    func makeCoordinator() -> PanelSession {
        PanelSession(api: api, copyText: Clipboard.copy, proof: proof, compose: compose, navigate: navigate, openLink: openLink, failed: failed)
    }

    func makeUIView(context: Context) -> WKWebView {
        let web = context.coordinator.makeWebView(page: panel.rawValue, item: taskID)
        web.isOpaque = false
        web.scrollView.backgroundColor = .clear
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.update(web, revision: revision)
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: PanelSession) {
        coordinator.close(web)
    }
}
