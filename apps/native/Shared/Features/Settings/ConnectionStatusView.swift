import SwiftUI

struct ConnectionStatusView: View {
    @Environment(TotStore.self) private var store
    @Binding var showPairing: Bool

    var body: some View {
        VStack(spacing: 24) {
            CompanionView(appearance: store.appearance, accent: store.accent)
                .frame(width: 88, height: 88).accessibilityHidden(true)
            ProgressView("Connecting to your Tot host")
                .font(.headline)
            if let endpoint = store.connection?.endpoint {
                Text(endpoint).font(.callout).foregroundStyle(.secondary)
                    .multilineTextAlignment(.center).textSelection(.enabled)
            }
            Text("Your conversation will appear after the host confirms this connection. Your saved draft is retained.")
                .foregroundStyle(.secondary).multilineTextAlignment(.center)
            ErrorBanner()
            Button("Retry connection") { store.reconnect() }.buttonStyle(.glassProminent)
            Button("Use a new pairing link") { showPairing = true }.buttonStyle(.glass)
        }
        .padding(24).frame(maxWidth: 420)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(TotPalette.background)
        .accessibilityIdentifier("tot.connecting")
    }
}
