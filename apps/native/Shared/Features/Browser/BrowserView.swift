import SwiftUI
import WebKit

struct BrowserView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var model: BrowserModel
    @FocusState private var addressFocused: Bool
    @State private var toolbarCollapsed = false
    @State private var pageBackground: Color?
    #if DEBUG
    @State private var diagnosticGeneration = 0
    @State private var layoutDiagnostic = ""
    @State private var scrollDiagnostic = ""
    @State private var maximumHorizontalOffset: CGFloat = 0
    #endif

    var body: some View {
        VStack(spacing: 0) {
            // Keep WebKit inside the page viewport, including when the site uses viewport-fit=cover.
            Color.clear.frame(height: 1).accessibilityHidden(true)
            if model.started {
                GeometryReader { bounds in
                    WebView(model.page)
                        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                        #if DEBUG
                        .webViewOnScrollGeometryChange(for: BrowserScrollProbe.self, of: { BrowserScrollProbe($0) }) { _, value in
                            maximumHorizontalOffset = max(maximumHorizontalOffset, abs(value.x))
                            scrollDiagnostic = " nativeScroll=" + value.description + " maxHorizontalOffset=" + String(describing: maximumHorizontalOffset)
                        }
                        #endif
                        // WebView expands its UIKit surface internally; clip it to this mode's visible bounds.
                        .frame(width: bounds.size.width, height: bounds.size.height)
                        .clipped()
                        #if DEBUG
                        .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { frame in
                            layoutDiagnostic = " nativeLayoutTop=\(frame.minY) nativeLayoutHeight=\(frame.height)"
                        }
                        #endif
                        .accessibilityIdentifier("tot.browser-page")
                }
            } else {
                ContentUnavailableView {
                    Label("Browse with Tot", systemImage: "globe")
                } description: {
                    Text("Search with Brave or enter a website address. Public sites and reachable private sites use their own sign-in session.")
                }
            }
            if toolbarCollapsed {
                HStack {
                    Button { toolbarCollapsed = false } label: {
                        Text(model.page.url?.host ?? "Address").lineLimit(1)
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .accessibilityLabel("Show address bar")
                    closeButton
                }
                .padding(.horizontal, 12)
            } else {
                addressBar.padding(.horizontal, 12).padding(.vertical, 4)
            }
        }
        // Only the page color extends behind the system indicators. Web content stays
        // within the safe viewport, including sites with viewport-fit=cover.
        .background((model.page.themeColor ?? pageBackground ?? Color(uiColor: .systemBackground)).ignoresSafeArea())
        .preferredColorScheme(chromeScheme)
        .task(id: model.page.isLoading) {
            if model.page.isLoading { pageBackground = nil; return }
            guard model.started, model.page.themeColor == nil, let url = model.page.url else { return }
            let script = """
            for (const element of [document.body, document.documentElement]) {
              if (!element) continue;
              const ctx = document.createElement('canvas').getContext('2d');
              ctx.fillStyle = getComputedStyle(element).backgroundColor;
              ctx.fillRect(0, 0, 1, 1);
              const [r,g,b,a] = ctx.getImageData(0,0,1,1).data;
              if (a === 255) return [r,g,b];
            }
            return null;
            """
            guard let rgb = try? await model.page.callJavaScript(script) as? [Double],
                  !Task.isCancelled, model.page.url == url, rgb.count == 3 else { return }
            pageBackground = Color(red: rgb[0]/255, green: rgb[1]/255, blue: rgb[2]/255)
        }
        .tint(.primary)
        #if DEBUG
        .task(id: "\(model.page.isLoading)-\(toolbarCollapsed)") {
            guard ProcessInfo.processInfo.environment["TOT_UI_BROWSER_DIAGNOSTICS"] == "1",
                  ProcessInfo.processInfo.environment["TOT_UI_BROWSER_FIXTURE"] == "1",
                  model.started, !model.page.isLoading else { return }
            await refreshDiagnostics()
        }
        .overlay(alignment: .bottomLeading) {
            if ProcessInfo.processInfo.environment["TOT_UI_BROWSER_DIAGNOSTICS"] == "1" {
                VStack {
                    Button("Add test overflow") {
                        Task { _ = try? await model.page.callJavaScript("document.body.style.minWidth = '200vw';") }
                    }.accessibilityIdentifier("tot.browser-test-overflow")
                    Button("Refresh viewport diagnostics") {
                        Task { await refreshDiagnostics() }
                    }.accessibilityIdentifier("tot.browser-refresh-diagnostics")
                    Text("Browser diagnostics").font(.tot(.caption2))
                        .accessibilityIdentifier("tot.browser-diagnostics")
                        .accessibilityValue(model.viewportDiagnostic + scrollDiagnostic + layoutDiagnostic)
                }
            }
        }
        #endif
        .onChange(of: model.page.url) { _, url in
            if !addressFocused, let url { model.address = url.absoluteString }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { model.stop(); Task { await model.page.pauseAllMediaPlayback() } }
        }
        .confirmationDialog("Open this page in the browser?", isPresented: Binding(
            get: { model.confirmation != nil }, set: { if !$0 { model.confirmation = nil } }
        ), titleVisibility: .visible) {
            if let url = model.confirmation {
                Button(url.scheme == "http" ? "Open unencrypted HTTP page" : "Open page") { model.confirmation = nil; model.open(url.absoluteString) }
            }
        } message: {
            Text(model.confirmation?.absoluteString ?? "")
        }
    }

    #if DEBUG
    private func refreshDiagnostics() async {
        let value = try? await model.page.callJavaScript(BrowserViewportProbe.script)
        diagnosticGeneration += 1
        model.viewportDiagnostic = (value as? String ?? "") + " nativeMeasurement=\(diagnosticGeneration) nativeContentMode=" + model.diagnosticContentMode + " nativeFullScreen=\(toolbarCollapsed) nativeApplicationName=" + (WKWebViewConfiguration().applicationNameForUserAgent ?? "nil")
    }
    #endif

    private var chromeScheme: ColorScheme? {
        guard let color = model.page.themeColor ?? pageBackground else { return nil }
        let rgb = color.resolve(in: EnvironmentValues())
        let luminance = 0.2126 * rgb.linearRed + 0.7152 * rgb.linearGreen + 0.0722 * rgb.linearBlue
        return luminance > 0.18 ? .light : .dark
    }

    private var closeButton: some View {
        Button("Close browser", systemImage: "xmark") { model.stop(); dismiss() }
            .labelStyle(.iconOnly).buttonStyle(FloatingBrowserControlStyle())
            .accessibilityIdentifier("tot.browser-close")
    }

    private var addressBar: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 0) {
                Button("Back", systemImage: "chevron.left") {
                    if let item = model.page.backForwardList.backList.last { model.go(item) }
                }
                .disabled(model.page.backForwardList.backList.isEmpty)
                .accessibilityIdentifier("tot.browser-back")
                Button("Forward", systemImage: "chevron.right") {
                    if let item = model.page.backForwardList.forwardList.first { model.go(item) }
                }
                .disabled(model.page.backForwardList.forwardList.isEmpty)
                .accessibilityIdentifier("tot.browser-forward")
                Divider().frame(height: 20).padding(.trailing, 10)
                TextField("Search Brave or enter address", text: $model.address).addressEntry().keyboardType(.webSearch).focused($addressFocused)
                    .submitLabel(.go).onSubmit { addressFocused = false; model.open(model.address) }
                    .accessibilityIdentifier("tot.browser-address")
                    .font(.tot(.callout)).frame(minHeight: 44)
                if addressFocused && !model.address.isEmpty {
                    Button("Clear address", systemImage: "xmark.circle.fill") { model.address = "" }
                        .labelStyle(.iconOnly).frame(width: 44, height: 44).foregroundStyle(.secondary)
                        .accessibilityIdentifier("tot.browser-clear")
                }
                Button(addressFocused ? "Go" : model.page.isLoading ? "Stop loading" : "Reload",
                       systemImage: addressFocused ? "arrow.right" : model.page.isLoading ? "xmark" : "arrow.clockwise") {
                    if addressFocused { addressFocused = false; model.open(model.address) }
                    else if model.page.isLoading { model.stop() } else { model.reload() }
                }
                .labelStyle(.iconOnly).frame(width: 44, height: 44)
                .accessibilityIdentifier("tot.browser-reload")
                if model.started && !addressFocused {
                    Button("Hide address bar", systemImage: "chevron.down") { toolbarCollapsed = true }
                }
                closeButton
            }
            .labelStyle(.iconOnly).buttonStyle(FloatingBrowserControlStyle())
            .padding(.horizontal, 4)
            .glassEffect(.regular.interactive(), in: .capsule)
            if let url = model.page.url, BrowserAddress.isLoopback(url) {
                Text("Localhost is this iPhone").font(.tot(.caption)).foregroundStyle(.orange).padding(.horizontal, 14)
            } else if model.page.url?.scheme == "http" {
                Text("HTTP · Not encrypted").font(.tot(.caption)).foregroundStyle(.orange).padding(.horizontal, 14)
            }
            if let error = model.error {
                Text(error).font(.tot(.footnote)).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("tot.browser-error")
            }
            if model.page.isLoading {
                ProgressView(value: model.page.estimatedProgress).controlSize(.mini).padding(.horizontal, 14)
            }
        }
    }
}

private struct FloatingBrowserControlStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.frame(width: 44, height: 44).contentShape(.rect)
            .opacity(configuration.isPressed ? 0.55 : 1)
    }
}
