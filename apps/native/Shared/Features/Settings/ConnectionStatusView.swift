import SwiftUI

struct ConnectionStatusView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Binding var showPairing: Bool

    var body: some View {
        VStack(spacing: 20) {
            CompanionView()
                .frame(width: 88, height: 88).accessibilityHidden(true)
            VStack(spacing: 10) {
                Text(store.hostUpdateTitle ?? store.connectionIssue?.title ?? "Reconnecting to Tot")
                    .font(.tot(.title2, weight: .medium))
                ProgressView().controlSize(.small)
            }
            if let endpoint = store.connection?.endpoint, let host = URL(string: endpoint)?.host() {
                Label(host, systemImage: "network").font(.tot(.callout)).foregroundStyle(.secondary)
                    .multilineTextAlignment(.center).textSelection(.enabled)
            }
            Text(store.hostUpdateTitle != nil
                 ? "Tot will keep your draft and reopen chat when it has synced."
                 : store.connectionIssue?.guidance ?? "Waiting for your saved host. We’ll retry automatically and restore your conversation when it responds.")
                .foregroundStyle(.secondary).multilineTextAlignment(.center)
            Label("Your pairing and saved draft are kept on this iPhone.", systemImage: "lock.shield")
                .font(.tot(.footnote)).foregroundStyle(.secondary).multilineTextAlignment(.center)
            Button("Retry connection") { store.reconnect() }.buttonStyle(.glassProminent).tint(Color(uiColor: .label)).foregroundStyle(Color(uiColor: .systemBackground))
            Button("Choose another host") { showPairing = true }.buttonStyle(.glass)
                .accessibilityHint("Open pairing settings without removing the saved host or draft")
        }
        .padding(24).frame(maxWidth: 420)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(theme.background)
        .accessibilityIdentifier("tot.connecting")
    }
}
