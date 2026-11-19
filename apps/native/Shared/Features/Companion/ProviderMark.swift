import SwiftUI

/// Desktop's T3 provider marks (web/src/lib/provider-icons.ts), including light and dark variants.
struct ProviderMark: View {
    let driver: String?
    var size: CGFloat = 18
    var body: some View {
        Group {
            if let driver, UIImage(named: "Provider-" + driver) != nil {
                Image("Provider-" + driver).renderingMode(.original).resizable().scaledToFit()
            } else {
                Image(systemName: "cpu").resizable().scaledToFit().foregroundStyle(.secondary)
            }
        }.frame(width: size, height: size).accessibilityHidden(true)
    }
}
