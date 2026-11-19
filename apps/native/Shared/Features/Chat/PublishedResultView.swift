import SwiftUI
import WebKit

/// Interactive publications run in a sandboxed child frame with no paired session or settings bridge.
private struct PublishedHTML: UIViewRepresentable {
    let document: String
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: .zero, configuration: config)
        let data = Data(document.utf8).base64EncodedString()
        web.loadHTMLString("""
          <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
          <meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src data:; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; connect-src 'none'; form-action 'none'; base-uri 'none'">
          <style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}</style>
          <iframe title="Published result" sandbox="allow-scripts" src="data:text/html;base64,\(data)"></iframe>
          """, baseURL: nil)
        return web
    }
    func updateUIView(_ web: WKWebView, context: Context) {}
}

struct PublishedResultView: View {
    @Environment(TotStore.self) private var store
    let id: String
    let title: String
    var artifact = false
    @State private var document: String?
    @State private var image: UIImage?
    @State private var html = false
    @State private var truncated = false
    @State private var error: String?
    private struct Target: Decodable, Sendable {
        let projectId, path: String
        let workspace: Workspace
        struct Workspace: Decodable, Sendable { let kind, threadId: String }
    }
    private struct File: Decodable, Sendable { let kind: String; let text, url: String?; let truncated: Bool? }

    var body: some View {
        Group {
            if let error {
                ContentUnavailableView { Label("Preview unavailable", systemImage: "doc") }
                    description: { Text(error) } actions: { Button("Try again") { Task { await load() } } }
            } else if let image {
                ScrollView { Image(uiImage: image).resizable().scaledToFit().accessibilityLabel(title) }
            } else if let document, html { PublishedHTML(document: document) }
            else if let document {
                ScrollView {
                    VStack(alignment: .leading) {
                        if truncated { Text("Showing the first part of this file.").font(.footnote).foregroundStyle(.secondary) }
                        MarkdownView(text: document)
                    }.padding()
                }
            } else { ProgressView("Opening result…") }
        }.navigationTitle(title).inlineNavigationTitle()
            .task(id: id) { await load() }
    }

    private func path(_ route: String, _ items: [String: String]) throws -> String {
        var parts = URLComponents()
        parts.path = route
        parts.queryItems = items.map { URLQueryItem(name: $0.key, value: $0.value) }
        guard let path = parts.string else { throw TotError.message("Invalid result reference.") }
        return path
    }

    private func load() async {
        error = nil
        do {
            guard let api = store.api else { throw TotError.message("Reconnect to open this result.") }
            if artifact {
                let bytes = try await api.getData(path("/api/artifact", ["id": id]))
                guard let content = String(data: bytes, encoding: .utf8) else { throw TotError.message("The publication could not be read.") }
                html = true; document = content
            } else {
                let target: Target = try await api.get(path("/api/workbench/result-preview", ["id": id]))
                guard target.workspace.kind == "thread", !target.workspace.threadId.isEmpty else { throw TotError.message("The worker workspace is unavailable.") }
                let file: File = try await api.get(path("/api/workbench/file", ["projectId": target.projectId, "path": target.path, "target": "thread:" + target.workspace.threadId]))
                if file.kind == "image", let resource = file.url, resource.hasPrefix("/api/workbench/content?"),
                   let decoded = UIImage(data: try await api.getData(resource)) { image = decoded }
                else if file.kind == "text", let text = file.text {
                    truncated = file.truncated == true
                    html = !truncated && ["htm", "html"].contains((target.path as NSString).pathExtension.lowercased())
                    document = text
                } else { throw TotError.message("This file has no supported preview.") }
            }
        } catch is CancellationError { } catch { self.error = error.localizedDescription }
    }
}
