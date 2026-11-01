import SwiftUI
import WebKit

struct BrowserView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var model: BrowserModel
    @FocusState private var addressFocused: Bool
    @State private var showInfo = false
    @State private var controlsHidden = false

    var body: some View {
        Group {
            if model.started {
                WebView(model.page)
                    .accessibilityIdentifier("tot.browser-page")
            } else {
                ContentUnavailableView {
                    Label("Browse with Tot", systemImage: "globe")
                } description: {
                    Text("Search with Brave or enter a website address. Public sites and reachable private sites use their own sign-in session.")
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 6) {
                if !controlsHidden { addressBar }
                HStack(spacing: 6) {
                    Button("Close browser", systemImage: "xmark") { model.stop(); dismiss() }
                        .accessibilityIdentifier("tot.browser-close")
                    if !controlsHidden {
                        Spacer(minLength: 0)
                        HStack(spacing: 0) {
                            Button("Back", systemImage: "chevron.left") {
                                if let item = model.page.backForwardList.backList.last { model.go(item) }
                            }.frame(width: 44, height: 44).disabled(model.page.backForwardList.backList.isEmpty).accessibilityIdentifier("tot.browser-back")
                            Button("Forward", systemImage: "chevron.right") {
                                if let item = model.page.backForwardList.forwardList.first { model.go(item) }
                            }.frame(width: 44, height: 44).disabled(model.page.backForwardList.forwardList.isEmpty).accessibilityIdentifier("tot.browser-forward")
                        }.buttonStyle(.plain).glassEffect(.regular.interactive(), in: .capsule)
                        Spacer(minLength: 0)
                        Button("Browser details", systemImage: "info.circle") { showInfo = true }
                        Button("Hide browser controls", systemImage: "arrow.up.left.and.arrow.down.right") {
                            addressFocused = false; controlsHidden = true
                        }
                    } else {
                        Spacer(minLength: 0)
                        Text(model.page.url?.host ?? "Tot browser").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        Spacer(minLength: 0)
                        Button("Show browser controls", systemImage: "arrow.down.right.and.arrow.up.left") { controlsHidden = false }
                    }
                }
                .labelStyle(.iconOnly).buttonStyle(BrowserControlStyle())
            }
            .padding(.horizontal, 12).padding(.top, 4).padding(.bottom, 8)
            .background(.background)
        }
        .tint(.primary)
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
        .sheet(isPresented: $showInfo) {
            NavigationStack {
                List {
                    Section("Reach your development server") {
                        Text("localhost and 127.0.0.1 point to this iPhone. They do not point to the computer running Tot.")
                        Text("Use a deployed HTTPS address, or your computer’s reachable Tailscale or Wi-Fi address and port. The server must already listen on that address. Tot does not start servers or expose ports here.")
                    }
                    Section("Website sign-in") {
                        Text("Website cookies are kept in this app’s WebKit storage. You may need to sign in again. Safari and desktop sessions are not copied, and Tot’s pairing credentials are never sent to websites.")
                        Text("Some external-app sign-ins, downloads, permissions and browser extensions require a full browser. This preview does not emulate native app APIs.")
                    }
                }
                .navigationTitle("Browser details").navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("Done") { showInfo = false } }
            }.presentationDetents([.large])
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

private struct BrowserControlStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.frame(width: 44, height: 44)
            .opacity(configuration.isPressed ? 0.55 : 1)
            .glassEffect(.regular.interactive(), in: .circle)
    }
}
