import Foundation
import UniformTypeIdentifiers
import WebKit

/// Only the signed, bundled settings document can call the native transport.
@MainActor
final class PanelSession: NSObject, WKScriptMessageHandlerWithReply, WKURLSchemeHandler, WKNavigationDelegate {
    private let api: BackendClient
    private let proof: (String) async throws -> Void
    private let compose: (String) throws -> Void
    private let copyText: (String) -> Void
    private let navigate: (String) -> Void
    private let openLink: (URL) -> Void
    private let failed: (String) -> Void
    private let resources: URL
    private var loads: [ObjectIdentifier: Task<Void, Never>] = [:]
    private var revision: Int64?
    private var active = true
    private let handlers = ["context", "request", "navigate", "compose", "proof", "copy"]
    private static let origin = URL(string: "tot-panel://app/index.html")!

    init(api: BackendClient, resources: URL = (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appendingPathComponent("HostPanels"),
         copyText: @escaping (String) -> Void, proof: @escaping (String) async throws -> Void, compose: @escaping (String) throws -> Void, navigate: @escaping (String) -> Void, openLink: @escaping (URL) -> Void, failed: @escaping (String) -> Void) {
        self.copyText = copyText
        self.proof = proof
        self.compose = compose
        self.api = api
        self.resources = resources
        self.navigate = navigate
        self.openLink = openLink
        self.failed = failed
    }

    func makeWebView(page: String, item: String? = nil) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(self, forURLScheme: "tot-panel")
        for name in handlers { config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: name) }
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        var address = URLComponents(url: Self.origin, resolvingAgainstBaseURL: false)!
        address.fragment = item.map { page + "/" + $0 } ?? page
        web.load(URLRequest(url: address.url!))
        return web
    }

    func update(_ web: WKWebView, revision next: Int64?) {
        defer { revision = next }
        guard revision != nil, revision != next else { return }
        web.evaluateJavaScript("window.dispatchEvent(new Event('tot-host-change'))", completionHandler: nil)
    }

    func close(_ web: WKWebView) {
        active = false
        web.stopLoading()
        for task in loads.values { task.cancel() }
        loads.removeAll()
        for name in handlers { web.configuration.userContentController.removeScriptMessageHandler(forName: name, contentWorld: .page) }
        web.navigationDelegate = nil
    }

    private static func trusted(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == origin.scheme && url.host == origin.host && url.path == origin.path
            && url.user == nil && url.password == nil && url.port == nil && url.query == nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        if action.targetFrame?.isMainFrame == true, Self.trusted(action.request.url) { return .allow }
        if action.navigationType == .linkActivated, let url = action.request.url, ["https", "http"].contains(url.scheme) {
            openLink(url)
        }
        return .cancel
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failed("The settings page closed unexpectedly.") }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if active && (error as NSError).code != NSURLErrorCancelled { failed(error.localizedDescription) }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard active, message.frameInfo.isMainFrame, Self.trusted(message.frameInfo.request.url) else {
            replyHandler(nil, "Unknown settings document."); return
        }
        switch message.name {
        case "context":
            let record = api.record
            replyHandler(["instanceId": record.instanceId, "endpoint": record.endpoint, "origin": record.origin,
                          "deviceId": record.deviceId, "scopes": record.scopes, "label": record.endpoint,
                          "deviceLabel": "iPhone", "expiresAt": record.expiresAt as Any? ?? NSNull()], nil)
        case "copy":
            guard let text = message.body as? String, text.utf8.count <= 256000 else { replyHandler(nil, "The copied text is too long."); return }
            copyText(text); replyHandler(true, nil)
        case "proof":
            guard let id = message.body as? String else { replyHandler(nil, "Invalid proof."); return }
            Task {
                do { try await proof(id); replyHandler(true, nil) }
                catch { replyHandler(nil, error.localizedDescription) }
            }
        case "compose":
            guard let text = message.body as? String, !text.isEmpty, text.utf16.count <= 30000 else {
                replyHandler(nil, "The draft is too long."); return
            }
            do { try compose(text); replyHandler(true, nil) }
            catch { replyHandler(nil, error.localizedDescription) }
        case "navigate":
            replyHandler(true, nil)
            if let page = message.body as? String { navigate(page) }
        case "request":
            guard let value = message.body as? [String: Any], let path = value["path"] as? String,
                  let method = value["method"] as? String, ["GET", "POST"].contains(method),
                  let address = URLComponents(string: path), address.scheme == nil, address.host == nil,
                  address.fragment == nil, address.path.range(of: #"^/api/[a-z0-9_-]+(/[a-z0-9_-]+)*$"#, options: .regularExpression) != nil else {
                replyHandler(nil, "Invalid settings request."); return
            }
            Task {
                do {
                    guard active else { throw CancellationError() }
                    let bytes: Data
                    if method == "GET" { bytes = try await api.getData(path) }
                    else {
                        guard let json = value["body"] as? String,
                              let body = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else {
                            throw TotError.message("Invalid settings change.")
                        }
                        bytes = try await api.postData(path, body)
                    }
                    if method == "GET", let image = Self.imageType(address.path, bytes) {
                        replyHandler(["status": 200, "base64": bytes.base64EncodedString(), "type": image], nil); return
                    }
                    guard let json = String(data: bytes, encoding: .utf8) else { throw TotError.message("Expected a JSON response.") }
                    replyHandler(["status": 200, "json": json], nil)
                } catch TotError.http(let status, let detail) {
                    let data = try? JSONEncoder().encode(["error": detail])
                    replyHandler(["status": status, "json": data.flatMap { String(data: $0, encoding: .utf8) } ?? "{}"], nil)
                } catch { replyHandler(nil, error.localizedDescription) }
            }
        default: replyHandler(nil, "Unknown action.")
        }
    }

    /// Icons and pictures are bytes, not JSON. SVG must keep its type to render; WebKit sniffs raster formats.
    private static func imageType(_ path: String, _ bytes: Data) -> String? {
        guard ["/api/act-as/picture", "/api/project-icon"].contains(path), bytes.count <= 8 * 1024 * 1024 else { return nil }
        let head = String(decoding: bytes.prefix(512), as: UTF8.self)
        return head.contains("<svg") ? "image/svg+xml" : "image/png"
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        loads[id] = Task {
            defer { loads[id] = nil }
            do {
                guard let url = task.request.url, url.host == "app", task.request.httpMethod == "GET" else { throw URLError(.badURL) }
                let bytes: Data
                let mime: String
                if ["/api/act-as/picture", "/api/project-icon"].contains(url.path) {
                    let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQuery
                    bytes = try await api.getData(url.path + (query.map { "?" + $0 } ?? ""))
                    // These resources are images, never executable settings content.
                    mime = "image/png"
                } else {
                    let file = resources.appendingPathComponent(url.path).standardizedFileURL
                    guard file.path.hasPrefix(resources.standardizedFileURL.path + "/") else { throw URLError(.badURL) }
                    bytes = try Data(contentsOf: file, options: .mappedIfSafe)
                    switch file.pathExtension {
                    case "js": mime = "text/javascript"
                    case "css": mime = "text/css"
                    case "html": mime = "text/html"
                    default: mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                    }
                }
                try Task.checkCancellation()
                task.didReceive(URLResponse(url: url, mimeType: mime, expectedContentLength: bytes.count, textEncodingName: nil))
                task.didReceive(bytes)
                task.didFinish()
            } catch { if !Task.isCancelled { task.didFailWithError(error) } }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        loads.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }
}
