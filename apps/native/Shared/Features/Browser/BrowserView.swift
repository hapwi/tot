import SwiftUI
import WebKit

struct BrowserView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var model: BrowserModel
    @FocusState private var addressFocused: Bool
    @State private var controlsHidden = false

    var body: some View {
        Group {
            if model.started {
                WebView(model.page)
                    .ignoresSafeArea(.container)
                    .accessibilityIdentifier("tot.browser-page")
            } else {
                ContentUnavailableView {
                    Label("Browse with Tot", systemImage: "globe")
                } description: {
                    Text("Search with Brave or enter a website address. Public sites and reachable private sites use their own sign-in session.")
                }
            }
        }
        .overlay(alignment: .top) {
            GlassEffectContainer(spacing: 8) {
                VStack(spacing: 8) {
                    if !controlsHidden { addressBar }
                    HStack(spacing: 8) {
                        if !controlsHidden {
                            HStack(spacing: 0) {
                                Button("Back", systemImage: "chevron.left") {
                                    if let item = model.page.backForwardList.backList.last { model.go(item) }
                                }.frame(width: 44, height: 44).disabled(model.page.backForwardList.backList.isEmpty).accessibilityIdentifier("tot.browser-back")
                                Button("Forward", systemImage: "chevron.right") {
                                    if let item = model.page.backForwardList.forwardList.first { model.go(item) }
                                }.frame(width: 44, height: 44).disabled(model.page.backForwardList.forwardList.isEmpty).accessibilityIdentifier("tot.browser-forward")
                            }
                            .buttonStyle(FloatingBrowserControlStyle())
                            .glassEffect(.regular.interactive(), in: .capsule)
                        }
                        Spacer(minLength: 0)
                        HStack(spacing: 0) {
                            Button(controlsHidden ? "Show browser controls" : "Hide browser controls",
                                   systemImage: controlsHidden ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") {
                                addressFocused = false; controlsHidden.toggle()
                            }.frame(width: 44, height: 44)
                            Button("Close browser", systemImage: "xmark") { model.stop(); dismiss() }.frame(width: 44, height: 44)
                                .accessibilityIdentifier("tot.browser-close")
                        }
                        .buttonStyle(FloatingBrowserControlStyle())
                        .glassEffect(.regular.interactive(), in: .capsule)
                    }
                    .labelStyle(.iconOnly)
                    .font(.body)
                }
                .buttonStyle(FloatingBrowserControlStyle())
            }
            .padding(.horizontal, 12).padding(.top, 4)
        }
        .tint(.primary)
        #if DEBUG
        .task(id: model.page.isLoading) {
            guard ProcessInfo.processInfo.environment["TOT_UI_BROWSER_DIAGNOSTICS"] == "1",
                  ProcessInfo.processInfo.environment["TOT_UI_BROWSER_FIXTURE"] == "1",
                  model.started, !model.page.isLoading else { return }
            let value = try? await model.page.callJavaScript(BrowserViewportProbe.script)
            model.viewportDiagnostic = (value as? String ?? "") + " nativeContentMode=" + model.diagnosticContentMode + " nativeApplicationName=" + (WKWebViewConfiguration().applicationNameForUserAgent ?? "nil")
        }
        .overlay(alignment: .bottomLeading) {
            if ProcessInfo.processInfo.environment["TOT_UI_BROWSER_DIAGNOSTICS"] == "1" {
                Text("Browser diagnostics").font(.caption2)
                    .accessibilityIdentifier("tot.browser-diagnostics")
                    .accessibilityValue(model.viewportDiagnostic)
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

    private var addressBar: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 0) {
                Image(systemName: model.page.url?.scheme == "http" ? "lock.open" : "magnifyingglass")
                    .font(.footnote).foregroundStyle(.secondary).padding(.leading, 14).padding(.trailing, 8)
                    .accessibilityHidden(true)
                TextField("Search Brave or enter address", text: $model.address).addressEntry().keyboardType(.webSearch).focused($addressFocused)
                    .submitLabel(.go).onSubmit { addressFocused = false; model.open(model.address) }
                    .accessibilityIdentifier("tot.browser-address")
                    .font(.callout).frame(minHeight: 44)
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
            }
            .glassEffect(.regular.interactive(), in: .capsule)
            if let url = model.page.url, BrowserAddress.isLoopback(url) {
                Text("Localhost is this iPhone").font(.caption).foregroundStyle(.orange).padding(.horizontal, 14)
            } else if model.page.url?.scheme == "http" {
                Text("HTTP · Not encrypted").font(.caption).foregroundStyle(.orange).padding(.horizontal, 14)
            }
            if let error = model.error {
                Text(error).font(.footnote).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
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
