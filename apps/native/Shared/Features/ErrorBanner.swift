import SwiftUI

/// Web shell notice: a dismissible destructive alert in the composer dock, not a full-width bar.
struct ErrorBanner: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store

    var body: some View {
        if let error = store.error {
            HStack(alignment: .top, spacing: 4) {
                Text(error).font(.tot(.footnote)).foregroundStyle(theme.destructive)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
                    .padding(.vertical, 12)
                Button("Dismiss error", systemImage: "xmark") { store.error = nil }
                    .labelStyle(.iconOnly).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                    .frame(width: 44, height: 44)
            }
            .padding(.leading, 14)
            .frame(maxHeight: 128)
            .background(theme.card, in: .rect(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.destructive.opacity(0.35)) }
            .accessibilityElement(children: .contain)
            .accessibilityAddTraits(.updatesFrequently)
        }
    }
}
