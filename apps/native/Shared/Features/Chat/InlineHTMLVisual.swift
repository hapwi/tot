import SwiftUI
import WebKit

/// Uses Tot's signed attachment route for native T3 publishes, and the existing
/// artifact route for publications from linked or older worker threads.
struct InlineHTMLVisual: View {
    @Environment(TotStore.self) private var store
    let reference: HTMLVisualReference
    var storedArtifact = false

    @State private var source: VisualDocument.Source?
    @State private var failed = false
    @State private var attempt = 0
    @State private var expanded = false
    @State private var width = 375.0
    @State private var measured: VisualDocument.Size?

    var body: some View {
        let height = reference.frameHeight(at: width, contentHeight: measured?.height)
        VStack(alignment: .trailing, spacing: 4) {
            if let source, !failed {
                Button("Expand \(reference.title)", systemImage: "arrow.up.left.and.arrow.down.right") { expanded = true }
                    .labelStyle(.iconOnly).font(.tot(.subheadline))
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityIdentifier("tot.visual.expand")
                VisualDocument(source: source, title: reference.title,
                               scrolling: measured.map { $0.height > height + 1 || $0.horizontal } ?? storedArtifact,
                               onSize: { measured = $0 }, onFailure: { failed = true })
                    .frame(height: height)
            } else if failed {
                HStack {
                    Text("This visualization couldn't load.").foregroundStyle(.secondary)
                    Button("Retry") { attempt += 1 }.frame(minHeight: 44)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .font(.tot(.subheadline))
            } else {
                ProgressView("Loading visualization…")
                    .font(.tot(.subheadline))
                    .frame(maxWidth: .infinity, minHeight: min(height, 180))
            }
        }
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
        .accessibilityIdentifier("tot.visual.html")
        .task(id: attempt) { await load() }
        .fullScreenCover(isPresented: $expanded) {
            NavigationStack {
                if let source {
                    VisualDocument(source: source, title: reference.title, scrolling: true,
                                   onSize: { _ in }, onFailure: { failed = true; expanded = false })
                        .padding(.horizontal, 8)
                        .navigationTitle(reference.title)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) { Button("Done") { expanded = false } }
                        }
                }
            }
            .modifier(ConversationThemeModifier())
        }
    }

    private func load() async {
        failed = false
        source = nil
        measured = nil
        do {
            let next: VisualDocument.Source
            if storedArtifact {
                var address = URLComponents()
                address.path = "/api/artifact"
                address.queryItems = [.init(name: "id", value: reference.attachmentId)]
                guard let api = store.api, let path = address.string,
                      let document = String(data: try await api.getData(path), encoding: .utf8) else {
                    throw TotError.message("The publication could not be read.")
                }
                next = .document(document)
            } else {
                next = .signed(try await store.visualURL(reference))
            }
            try Task.checkCancellation()
            source = next
        } catch {
            if !Task.isCancelled && !(error is CancellationError) { failed = true }
        }
    }
}

/// Adapted from T3 Code's HtmlRenderWebView (MIT, Shared/Upstream/T3-LICENSE.txt).
/// The WKWebView carries only a signed asset URL or an opaque iframe. The isolated
/// script world measures layout and handles real link taps without exposing native APIs.
private struct VisualDocument: UIViewRepresentable {
    enum Source: Equatable { case signed(URL), document(String) }
    struct Size { let height: Double; let horizontal: Bool }
    let source: Source
    let title: String
    let scrolling: Bool
    let onSize: (Size) -> Void
    let onFailure: () -> Void
    @Environment(\.conversationTheme) private var theme
    @Environment(\.colorScheme) private var scheme
    @Environment(\.openURL) private var openURL

    func makeCoordinator() -> Coordinator { Coordinator(view: self) }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        controller.add(context.coordinator, contentWorld: Coordinator.world, name: "totVisual")
        controller.addUserScript(WKUserScript(source: Self.observeDocument, injectionTime: .atDocumentStart,
                                             forMainFrameOnly: false, in: Coordinator.world))
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController = controller
        config.allowsInlineMediaPlayback = true

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.accessibilityLabel = title
        context.coordinator.load(web)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.view = self
        web.scrollView.isScrollEnabled = scrolling
        web.scrollView.showsHorizontalScrollIndicator = scrolling
        web.scrollView.showsVerticalScrollIndicator = scrolling
        coordinator.applyTheme(web)
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.stopLoading()
        web.navigationDelegate = nil
        web.configuration.userContentController.removeScriptMessageHandler(forName: "totVisual", contentWorld: Coordinator.world)
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        static let world = WKContentWorld.world(name: "TotVisual")
        var view: VisualDocument
        private var initialURL: URL?
        private var appliedTheme: String?
        private var ready = false
        private var restarted = false

        init(view: VisualDocument) { self.view = view }

        func load(_ web: WKWebView) {
            ready = false
            appliedTheme = nil
            switch view.source {
            case .signed(let url):
                var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
                guard let fragment = view.themeJSON.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else {
                    view.onFailure(); return
                }
                components?.percentEncodedFragment = "t3-theme=" + fragment
                guard let address = components?.url else { view.onFailure(); return }
                initialURL = url
                web.load(URLRequest(url: address))
            case .document(let document):
                let data = Data(document.utf8).base64EncodedString()
                web.loadHTMLString("""
                  <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
                  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'">
                  <style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block;color-scheme:light dark}</style>
                  <iframe title="Published visualization" sandbox="allow-scripts" src="data:text/html;base64,\(data)"></iframe>
                  """, baseURL: nil)
            }
        }

        func applyTheme(_ web: WKWebView) {
            let payload = view.themeJSON
            guard ready, appliedTheme != payload else { return }
            appliedTheme = payload
            web.evaluateJavaScript("""
                (() => {
                    const {appearance, variables} = \(payload);
                    document.documentElement.style.colorScheme = appearance;
                    window.postMessage({jsonrpc:"2.0",method:"ui/notifications/host-context-changed",
                        params:{theme:appearance,styles:{variables}}},"*");
                    document.querySelector("iframe")?.contentWindow?.postMessage({type:"tot:theme",values:variables},"*");
                })()
                """, completionHandler: nil)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else { return .cancel }
            if action.navigationType == .linkActivated {
                openLink(url)
                return .cancel
            }
            if let initialURL {
                var destination = URLComponents(url: url, resolvingAgainstBaseURL: false)
                destination?.fragment = nil
                return action.targetFrame?.isMainFrame == true && destination?.url == initialURL ? .allow : .cancel
            }
            if action.targetFrame?.isMainFrame == true { return url.absoluteString == "about:blank" ? .allow : .cancel }
            return url.scheme == "data" ? .allow : .cancel
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigation: WKNavigationResponse) async -> WKNavigationResponsePolicy {
            guard initialURL != nil, navigation.isForMainFrame else { return .allow }
            guard let response = navigation.response as? HTTPURLResponse, response.statusCode == 200,
                  response.mimeType == "text/html",
                  let sandbox = response.value(forHTTPHeaderField: "Content-Security-Policy")?
                    .split(separator: ";").map({ $0.split(whereSeparator: \.isWhitespace) })
                    .first(where: { $0.first == "sandbox" }),
                  sandbox.contains("allow-scripts"), !sandbox.contains("allow-same-origin") else {
                view.onFailure()
                return .cancel
            }
            return .allow
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            ready = true
            applyTheme(webView)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
            if (error as NSError).code != NSURLErrorCancelled { view.onFailure() }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
            view.onFailure()
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            guard !restarted else { view.onFailure(); return }
            restarted = true
            load(webView)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            let publishedFrame = initialURL != nil
                ? message.frameInfo.isMainFrame
                : !message.frameInfo.isMainFrame && message.frameInfo.request.url?.scheme == "data"
            guard publishedFrame, let value = message.body as? [String: Any] else { return }
            if let height = value["height"] as? Double, height.isFinite, height > 0 {
                view.onSize(Size(height: height, horizontal: value["horizontal"] as? Bool == true))
            } else if let href = value["href"] as? String, let url = URL(string: href) {
                openLink(url)
            }
        }

        private func openLink(_ url: URL) {
            if ["https", "http"].contains(url.scheme?.lowercased() ?? ""), url.host != nil {
                view.openURL(url)
            }
        }
    }

    private var themeJSON: String {
        let dark = scheme == .dark
        let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
        let colors: [String: Color] = [
            "background": theme.background, "foreground": theme.foreground, "muted": theme.muted,
            "muted-foreground": theme.mutedForeground, "card": theme.card, "card-foreground": theme.foreground,
            "popover": theme.card, "popover-foreground": theme.foreground, "secondary": theme.muted,
            "secondary-foreground": theme.foreground, "border": theme.border, "input": theme.border,
            "primary": theme.foreground, "primary-foreground": theme.background, "ring": theme.settled,
            "accent": theme.settled, "accent-foreground": theme.background,
            "accent-surface": theme.muted, "accent-surface-foreground": theme.foreground,
            "warning": theme.waiting, "warning-foreground": theme.foreground,
            "destructive": theme.destructive, "destructive-foreground": theme.foreground,
            "success": theme.settled, "success-foreground": theme.background,
            "info": .blue, "info-foreground": theme.foreground,
            "code-background": theme.muted, "code-foreground": theme.foreground,
            "chart-1": .blue, "chart-2": .orange, "chart-3": .teal,
            "chart-4": .purple, "chart-5": .pink, "chart-6": .green
        ]
        var variables = ["--font-sans": "system-ui, sans-serif", "--font-mono": "ui-monospace, monospace", "--radius": "10px"]
        for (name, color) in colors {
            var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
            if UIColor(color).resolvedColor(with: traits).getRed(&red, green: &green, blue: &blue, alpha: &alpha) {
                variables["--" + name] = String(format: "rgb(%.0f %.0f %.0f / %.3f)", red * 255, green * 255, blue * 255, alpha)
            }
        }
        let data = try? JSONSerialization.data(withJSONObject: ["appearance": dark ? "dark" : "light", "variables": variables], options: .sortedKeys)
        return data.flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }

    private static let observeDocument = """
        (() => {
            const bridge = window.webkit.messageHandlers.totVisual;
            window.addEventListener("click", event => {
                if (!event.isTrusted || event.defaultPrevented) return;
                const link = event.composedPath().find(node => node instanceof HTMLAnchorElement && node.href);
                if (!link || !/^https?:/i.test(link.href)) return;
                event.preventDefault();
                bridge.postMessage({href: link.href});
            });
            document.addEventListener("DOMContentLoaded", () => {
                let previous = "";
                const measure = () => {
                    const body = document.body;
                    if (!body) return;
                    const height = Math.ceil(Math.max(body.scrollHeight, body.getBoundingClientRect().bottom + window.scrollY));
                    const horizontal = Math.max(body.scrollWidth, document.documentElement.scrollWidth) > innerWidth + 1;
                    const key = height + ":" + horizontal;
                    if (key !== previous) {
                        previous = key;
                        bridge.postMessage({height, horizontal});
                    }
                };
                const observer = new ResizeObserver(measure);
                observer.observe(document.documentElement);
                if (document.body) observer.observe(document.body);
                window.addEventListener("resize", measure);
                measure();
            }, {once: true});
        })();
        """
}
