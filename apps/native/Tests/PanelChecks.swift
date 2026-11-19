// Run on macOS with Tools/check-panels.sh and a built HostPanels directory.
import AppKit
import WebKit
import JavaScriptCore

private final class FixtureHost: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "fixture.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        var value: [String: Any] = [:]
        var status = 200
        if request.value(forHTTPHeaderField: "Authorization") != "Bearer fixture-key"
            || request.value(forHTTPHeaderField: "Origin") != "https://paired.invalid" {
            status = 401
        } else {
            switch url.path {
            case "/api/state", "/api/state/delta":
                value = ["instanceId": "fixture", "preferences": ["nickname": "Fixture"], "messages": [], "work": [],
                         "discovery": ["projects": [], "providers": []], "hapstack": ["version": "0.6.0"]]
            case "/api/machines": value = ["host": ["canManageDevices": false], "devices": []]
            case "/api/projects":
                value = ["ready": true, "projects": [["id": "one", "title": "Mobile fixture for international application development",
                                                       "workspaceRoot": "/source/mobile/InternationalApplicationDevelopmentRepository"]]]
            case "/api/routines": value = ["owner": "tot", "routines": [], "runs": []]
            case "/api/act-as": value = ["personas": []]
            case "/api/preferences": status = 403; value = ["error": "Fixture grant is read only."]
            default: status = 404; value = ["error": "Unknown fixture route."]
            }
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json", "X-Tot-Instance": "fixture"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: value))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@main @MainActor
struct PanelChecks {
    static func main() async throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureHost.self]
        let api = BackendClient(record: .init(endpoint: "https://fixture.invalid", instanceId: "fixture",
                                              origin: "https://paired.invalid", deviceId: "phone", accessToken: "fixture-key",
                                              expiresAt: nil, scopes: ["read"]), configuration: config)
        let resources = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        guard let rules = JSContext() else { throw TotError.message("JavaScriptCore unavailable.") }
        rules.evaluateScript(try String(contentsOf: resources.appendingPathComponent("draft.js"), encoding: .utf8))
        guard rules.evaluateScript("TotDraft.personaInvocation('Hey Ada, review it', [{id:'ada',name:'Ada'}]).id")?.toString() == "ada",
              rules.evaluateScript("TotDraft.messageText('Read it', [{version:1,kind:'tot-reply',contextId:'ref',label:'Reply',payload:{threadId:'t',environmentId:'e',messageId:'m',runId:null,quote:'hi'}}]).includes('tot-reply/ref')")?.toBool() == true
        else { throw TotError.message("The shared persona or context rules failed.") }
        var draft = ""
        let panel = PanelSession(api: api, resources: resources, copyText: { _ in }, proof: { _ in }, compose: { draft = $0 }, navigate: { _ in }, openLink: { _ in },
                                 failed: { print("Navigation error: \($0)") })
        let web = panel.makeWebView(page: "workers")
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 390, height: 844),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = web
        defer { panel.close(web); api.close() }
        try await wait(web, for: "Mobile fixture")
        if CommandLine.arguments.count > 2 {
            let image = try await web.takeSnapshot(configuration: nil)
            if let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
                try png.write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
            }
        }
        // An ellipsized row fits the viewport but hides its name. Check the text bounds too.
        window.setContentSize(NSSize(width: 320, height: 844))
        _ = try await web.evaluateJavaScript("document.documentElement.style.fontSize = '22px'")
        let fits = try await web.evaluateJavaScript("""
          const row = document.querySelector('.phone-project-row');
          const labels = Array.from(row.querySelectorAll('.truncate'));
          const action = row.querySelector('button').getBoundingClientRect();
          labels.length === 2 && labels.every(el => el.scrollWidth <= el.clientWidth + 1
            && getComputedStyle(el).whiteSpace === 'normal') && action.width >= 44 && action.height >= 44
            && innerWidth === 320 && document.documentElement.scrollWidth === innerWidth
          """) as? Bool
        guard fits == true else { throw TotError.message("A project label or menu does not fit the narrow phone layout.") }
        window.setContentSize(NSSize(width: 390, height: 844))
        _ = try await web.evaluateJavaScript("document.documentElement.style.removeProperty('font-size')")
        let context = try await web.callAsyncJavaScript("return await webkit.messageHandlers.context.postMessage(null)", arguments: [:], in: nil, contentWorld: .page) as? [String: Any]
        guard context?["accessToken"] == nil, context?["deviceId"] as? String == "phone" else { throw TotError.message("Unexpected device metadata.") }
        let result = try await web.callAsyncJavaScript("""
          return await webkit.messageHandlers.request.postMessage({method:'POST', path:'/api/preferences', body:'{"motion":false}'})
          """, arguments: [:], in: nil, contentWorld: .page) as? [String: Any]
        guard result?["status"] as? Int == 403 else { throw TotError.message("Host refusal was lost.") }
        web.load(URLRequest(url: URL(string: "tot-panel://app/index.html#routines")!))
        // A hash change alone does not reload the JavaScript entry.
        web.reload()
        try await wait(web, for: "No routines yet")
        _ = try await web.evaluateJavaScript("[...document.querySelectorAll('button')].find(b => b.textContent.includes('New routine')).click()")
        for _ in 0..<40 where draft.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
        guard draft == "Set up a routine that " else { throw TotError.message("The draft did not reach the composer.") }
        print("Passed WebKit phone-width projects, schedules, composer handoff, device identity and denied write.")
    }

    static func wait(_ web: WKWebView, for expected: String) async throws {
        var content = ""
        for _ in 0..<150 {
            content = (try? await web.evaluateJavaScript("document.body?.innerText ?? ''") as? String) ?? ""
            if content.contains(expected) { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw TotError.message("Expected \(expected). Document: \(content.prefix(700))")
    }
}
