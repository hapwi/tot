import SwiftUI

/// Every question or permission request that is waiting for the user, from the coordinator and
/// from project workers. Answering uses the exact request identity the backend reported.
struct DecisionsView: View {
    @Environment(TotStore.self) private var store

    private struct Route: Hashable {
        let key: String
        let worker: Bool
    }

    var body: some View {
        List {
            if !store.coordinatorRequests.isEmpty {
                Section("Tot") { rows(store.coordinatorRequests, worker: false) }
            }
            if !store.workerRequests.isEmpty {
                Section("Project workers") { rows(store.workerRequests, worker: true) }
            }
        }
        .overlay {
            if store.coordinatorRequests.isEmpty && store.workerRequests.isEmpty {
                ContentUnavailableView("Nothing needs you", systemImage: "checkmark.circle",
                                       description: Text("Questions and approvals from Tot and its workers appear here."))
            }
        }
        .navigationTitle("Decisions")
        .navigationDestination(for: Route.self) { route in
            if let request = (route.worker ? store.workerRequests : store.coordinatorRequests).first(where: { $0.key == route.key }) {
                RequestView(request: request, worker: route.worker)
            } else {
                ContentUnavailableView("This request was resolved", systemImage: "checkmark.circle")
            }
        }
        .refreshable { do { try await store.refresh() } catch { store.error = error.localizedDescription } }
    }

    private func rows(_ requests: [PendingRequest], worker: Bool) -> some View {
        ForEach(requests) { request in
            NavigationLink(value: Route(key: request.key, worker: worker)) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(request.heading).lineLimit(3)
                    Text(subtitle(request)).font(.tot(.caption)).foregroundStyle(.secondary)
                }.accessibilityElement(children: .combine)
            }
        }
    }

    private func subtitle(_ request: PendingRequest) -> String {
        if request.status == "unverified" { return "Needs host verification" }
        if request.status == "responding" { return "Answer sent" }
        return request.kind == "permission" ? "Permission request" : (request.projectTitle ?? "Question")
    }
}
