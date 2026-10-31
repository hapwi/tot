import SwiftUI

/// The canonical task projection and visibility rules used by the web composer task bar.
struct TasksView: View {
    @Environment(TotStore.self) private var store
    @State private var showFinished = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { context in
            let items = store.visibleTasks(at: context.date)
            let active = items.filter { !$0.finished }
            let done = items.filter(\.finished)
            List {
                ForEach(active) { task in
                    NavigationLink(value: task) { TaskRow(task: task) }
                }
                if !done.isEmpty {
                    DisclosureGroup("\(done.count) finished", isExpanded: $showFinished) {
                        ForEach(done) { task in
                            NavigationLink(value: task) { TaskRow(task: task) }
                        }
                    }
                }
            }
            .overlay {
                if items.isEmpty {
                    ContentUnavailableView("No tasks", systemImage: "checklist",
                                           description: Text("Current tasks appear here, matching the host’s task bar."))
                }
            }
        }
        .navigationTitle("Tasks")
        .navigationDestination(for: TaskSummary.self) { task in TaskDetailView(taskID: task.id) }
        .navigationDestination(for: WorkerReference.self) { worker in WorkerThreadView(worker: worker) }
        .refreshable { await reload() }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Refresh", systemImage: "arrow.clockwise") { Task { await reload() } }
            }
        }
    }

    private func reload() async {
        do { try await store.refresh() } catch { store.error = error.localizedDescription }
    }
}
