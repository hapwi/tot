import SwiftUI
import WebKit

struct BrowserView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOverEnabled
    @Bindable var model: BrowserModel
    @FocusState private var addressFocused: Bool
    @State private var toolbarCollapsed = false
    @State private var toolbarScroll = BrowserToolbarScroll()
    @State private var pageBackground: Color?
    #if DEBUG
    @State private var diagnosticGeneration = 0
    @State private var layoutDiagnostic = ""
    @State private var scrollDiagnostic = ""
    @State private var maximumHorizontalOffset: CGFloat = 0
    #endif

    var body: some View {
        VStack(spacing: 0) {
            // Keep the page below the status bar, including with viewport-fit=cover.
            Color.clear.frame(height: 1).accessibilityHidden(true)
            if model.started {
                GeometryReader { bounds in
                    WebView(model.page)
                        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                        .webViewOnScrollGeometryChange(for: BrowserScrollSample.self, of: BrowserScrollSample.init) {
                            pageDidScroll(from: $0, to: $1)
                        }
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
                .ignoresSafeArea(.container, edges: .bottom)
            } else {
                ContentUnavailableView {
                    Label("Browse with Tot", systemImage: "globe")
                } description: {
                    Text("Search with Brave or enter a website address. Public sites and reachable private sites use their own sign-in session.")
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .overlay(alignment: .bottom) {
            browserControls
                .environment(\.colorScheme, chromeScheme ?? colorScheme)
        }
        // Use the page's color behind the status bar while the page extends behind the bottom controls.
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
        .onChange(of: model.page.isLoading) { _, loading in
            if loading { setToolbarCollapsed(false) }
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

    private var chrome: BrowserChromePalette {
        BrowserChromePalette(scheme: chromeScheme ?? colorScheme)
    }

    private var closeButton: some View {
        Button("Close browser", systemImage: "xmark") { model.stop(); dismiss() }
            .labelStyle(.iconOnly)
            .accessibilityIdentifier("tot.browser-close")
    }

    private var browserControls: some View {
        GlassEffectContainer(spacing: 6) {
            controls
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 4)
        .foregroundStyle(chrome.foreground)
        .tint(chrome.foreground)
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 4) {
            if toolbarCollapsed {
                HStack(spacing: 8) {
                    Button { setToolbarCollapsed(false) } label: {
                        Label(model.page.url?.host ?? "Address", systemImage: "chevron.up")
                            .font(.tot(.footnote, weight: .medium))
                            .foregroundStyle(chrome.foreground)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 44)
                            .contentShape(.capsule)
                    }
                    .buttonStyle(.plain)
                    .modifier(BrowserGlassSurface(palette: chrome, interactive: true))
                    .accessibilityLabel("Show address bar")
                    .accessibilityValue(model.page.url?.host ?? "")
                    closeButton
                        .modifier(BrowserGlassSurface(palette: chrome, interactive: true))
                        .layoutPriority(1)
                }
                .buttonStyle(FloatingBrowserControlStyle(foreground: chrome.foreground))
                .frame(maxWidth: .infinity)
                .transition(.opacity)
            } else {
                VStack(spacing: 4) {
                    addressBar
                    if !addressFocused { navigationControls }
                }
                .transition(.opacity)
            }
            if let url = model.page.url, BrowserAddress.isLoopback(url) {
                browserNotice("Localhost is this iPhone", color: .orange)
            } else if model.page.url?.scheme == "http" {
                browserNotice("HTTP · Not encrypted", color: .orange)
            }
            if let error = model.error {
                browserNotice(error, color: .red)
                    .accessibilityIdentifier("tot.browser-error")
            }
            if model.page.isLoading {
                ProgressView(value: model.page.estimatedProgress).controlSize(.mini).padding(.horizontal, 14)
            }
        }
    }

    private func browserNotice(_ text: String, color: Color) -> some View {
        Text(text)
            .font(.tot(.caption))
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
            .background(chrome.background, in: .capsule)
    }

    private var addressBar: some View {
        let host = addressFocused ? nil : model.page.url?.host
        return HStack(spacing: 0) {
            Image(systemName: host == nil ? "magnifyingglass" : "globe")
                .font(.body)
                .foregroundStyle(chrome.secondary)
                .padding(.horizontal, 12)
                .accessibilityHidden(true)
            ZStack(alignment: .leading) {
                TextField("Search or enter address", text: $model.address,
                          prompt: Text("Search or enter address").foregroundStyle(chrome.secondary))
                    .addressEntry()
                    .keyboardType(.webSearch)
                    .focused($addressFocused)
                    .submitLabel(.go)
                    .onSubmit(openAddress)
                    .foregroundStyle(host == nil ? chrome.foreground : Color.clear)
                    .accessibilityIdentifier("tot.browser-address")
                if let host {
                    Text(host)
                        .foregroundStyle(chrome.foreground)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .font(.tot(.callout))
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            if addressFocused && !model.address.isEmpty {
                Button("Clear address", systemImage: "xmark.circle.fill") { model.address = "" }
                    .accessibilityIdentifier("tot.browser-clear")
            }
            Button(addressFocused ? "Go" : model.page.isLoading ? "Stop loading" : "Reload",
                   systemImage: addressFocused ? "arrow.right" : model.page.isLoading ? "xmark" : "arrow.clockwise") {
                if addressFocused { openAddress() }
                else if model.page.isLoading { model.stop() } else { model.reload() }
            }
            .disabled(addressFocused ? model.address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty : !model.started)
            .accessibilityIdentifier("tot.browser-reload")
        }
        .labelStyle(.iconOnly)
        .buttonStyle(FloatingBrowserControlStyle(foreground: chrome.foreground))
        .modifier(BrowserGlassSurface(palette: chrome, interactive: false))
    }

    private var navigationControls: some View {
        HStack {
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
            }
            .modifier(BrowserGlassSurface(palette: chrome, interactive: false))
            Spacer()
            HStack(spacing: 0) {
                if model.started {
                    Button("Hide address bar", systemImage: "chevron.down") { setToolbarCollapsed(true) }
                }
                closeButton
            }
            .modifier(BrowserGlassSurface(palette: chrome, interactive: false))
        }
        .labelStyle(.iconOnly)
        .buttonStyle(FloatingBrowserControlStyle(foreground: chrome.foreground))
    }

    private func openAddress() {
        addressFocused = false
        model.open(model.address)
    }

    private func pageDidScroll(from old: BrowserScrollSample, to new: BrowserScrollSample) {
        guard !addressFocused, !model.page.isLoading, !voiceOverEnabled else {
            toolbarScroll.reset()
            return
        }
        if let collapsed = toolbarScroll.update(from: old, to: new, collapsed: toolbarCollapsed) {
            setToolbarCollapsed(collapsed)
        }
    }

    private func setToolbarCollapsed(_ collapsed: Bool) {
        toolbarScroll.reset()
        guard toolbarCollapsed != collapsed else { return }
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.24)) {
            toolbarCollapsed = collapsed
        }
    }
}

private struct BrowserScrollSample: Hashable {
    let offset: CGFloat
    let limit: CGFloat
    let height: CGFloat

    init(_ geometry: ScrollGeometry) {
        height = geometry.containerSize.height.rounded()
        let insets = geometry.contentInsets.top + geometry.contentInsets.bottom
        limit = max(0, (geometry.contentSize.height + insets - geometry.containerSize.height).rounded())
        offset = min(limit, max(0, (geometry.contentOffset.y + geometry.contentInsets.top).rounded()))
    }
}

// Keeping scroll travel outside SwiftUI observation avoids rendering the toolbar on every pixel of a drag.
private final class BrowserToolbarScroll {
    private var travel: CGFloat = 0

    func reset() { travel = 0 }

    func update(from old: BrowserScrollSample, to new: BrowserScrollSample, collapsed: Bool) -> Bool? {
        let delta = new.offset - old.offset
        guard old.height == new.height, old.limit == new.limit else {
            reset()
            return nil
        }
        guard collapsed ? delta < 0 : delta > 0 && new.limit >= 72 else {
            reset()
            return nil
        }
        travel += abs(delta)
        if collapsed && (new.offset <= 1 || travel >= 24) { return false }
        if !collapsed && travel >= 48 { return true }
        return nil
    }
}

private struct BrowserChromePalette {
    let foreground: Color
    let secondary: Color
    let background: Color
    let field: Color
    let separator: Color

    init(scheme: ColorScheme) {
        // Resolve the whole palette against the browser, independently of the chat's custom foreground.
        let traits = UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)
        foreground = Color(uiColor: UIColor.label.resolvedColor(with: traits))
        secondary = Color(uiColor: UIColor.secondaryLabel.resolvedColor(with: traits))
        background = Color(uiColor: UIColor.systemBackground.resolvedColor(with: traits))
        field = Color(uiColor: UIColor.tertiarySystemFill.resolvedColor(with: traits))
        separator = Color(uiColor: UIColor.separator.resolvedColor(with: traits))
    }
}

private struct BrowserGlassSurface: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    let palette: BrowserChromePalette
    let interactive: Bool

    @ViewBuilder func body(content: Content) -> some View {
        if reduceTransparency {
            content
                .background(palette.field, in: .capsule)
                .background(palette.background, in: .capsule)
                .overlay { Capsule().strokeBorder(palette.separator, lineWidth: 0.5).allowsHitTesting(false) }
        } else {
            content.glassEffect(.regular.tint(palette.background.opacity(0.55)).interactive(interactive), in: .capsule)
        }
    }
}

private struct FloatingBrowserControlStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    let foreground: Color

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.frame(width: 44, height: 44).contentShape(.rect)
            .foregroundStyle(foreground)
            .opacity(isEnabled ? (configuration.isPressed ? 0.55 : 1) : 0.48)
    }
}
