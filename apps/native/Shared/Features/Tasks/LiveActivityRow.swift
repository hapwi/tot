import SwiftUI

struct LiveActivityRow: View {
    let item: LiveThread.Activity

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(item.title).font(.tot(.subheadline))
                Spacer(minLength: 0)
                if let status = item.status { Text(status).font(.tot(.caption)).foregroundStyle(.secondary) }
            }
            if let text = item.text, !text.isEmpty {
                Text(text).font(.tot(.caption)).foregroundStyle(.secondary).lineLimit(3)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
