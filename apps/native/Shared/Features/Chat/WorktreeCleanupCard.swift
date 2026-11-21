import SwiftUI

struct WorktreeCleanupCard: View {
    @Environment(TotStore.self) private var store
    @State private var decision: Decision?
    @State private var applying = false
    let card: BackendState.Coordinator.WorktreeCleanup

    private struct Decision: Decodable, Sendable {
        let status: String
        let reason: String?
    }

    var body: some View {
        let status = card.status == "pending" ? decision?.status ?? card.status : card.status
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "folder.badge.gearshape")
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                Text(status == "removed" ? "Worktree cleaned up" : status == "kept" ? "Worktree kept" : "Clean up this worktree?")
                    .font(.tot(.subheadline, weight: .semibold))
                Text(card.title).font(.tot(.footnote)).foregroundStyle(.secondary)
                if let reason = decision?.reason ?? card.reason {
                    Text(reason).font(.tot(.caption)).foregroundStyle(.secondary)
                }
                if status == "pending", store.connection?.canAnswer == true {
                    ViewThatFits(in: .horizontal) {
                        HStack { buttons }
                        VStack(alignment: .leading) { buttons }
                    }
                    .disabled(applying)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.fill.tertiary, in: .rect(cornerRadius: 14))
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var buttons: some View {
        Button(applying ? "Applying…" : "Yes, clean up") { Task { await answer(remove: true) } }
            .buttonStyle(.borderedProminent)
        Button("No, keep it") { Task { await answer(remove: false) } }
            .buttonStyle(.bordered)
    }

    private func answer(remove: Bool) async {
        guard !applying, let api = store.api else { return }
        applying = true
        defer { applying = false }
        do {
            decision = try await api.postResult("/api/worktree-cleanup/answer", ["id": card.id, "remove": remove])
        } catch {
            decision = Decision(status: "pending", reason: error.localizedDescription)
        }
    }
}
