import SwiftUI

/// An older task link opens the project thread that owned that work, read once from saved history.
/// Threads are the unit of work; there is no live task page.
struct TaskOwnerThreadView: View {
    @Environment(TotStore.self) private var store
    let taskID: String
    @State private var owner: WorkerReference?
    @State private var loaded = false

    private struct Saved: Decodable, Sendable { let items: [Lossy<TaskSummary>] }

    var body: some View {
        Group {
            if let owner {
                WorkerThreadView(worker: owner)
            } else if loaded {
                ContentUnavailableView(
                    "Thread unavailable",
                    systemImage: "person.2",
                    description: Text("This work's project thread is not known on this device. Open Threads to see current work.")
                )
            } else {
                ProgressView()
            }
        }
        .task(id: taskID) {
            defer { loaded = true }
            guard let api = store.api,
                  let id = taskID.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
                  let saved: Saved = try? await api.get("/api/tasks?taskId=\(id)") else { return }
            owner = saved.items.compactMap(\.value).first?.workers.last?.reference
        }
    }
}
