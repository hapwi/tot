import SwiftUI

struct ConversationTaskCard: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let taskID: String
    @State private var details = false
    @State private var worker: WorkerReference?
    @State private var threads = false

    var body: some View {
        if let task = store.tasks.first(where: { $0.id == taskID }) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 10) {
                    ProjectIconView(projectId: task.projectId)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(task.title).font(.tot(.subheadline, weight: .medium)).lineLimit(2)
                        if let summary = [task.activity, task.result, task.reason].compactMap({ $0 }).first(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
                            Text(summary).font(.tot(.subheadline)).foregroundStyle(.secondary).lineLimit(2)
                        }
                    }
                    Spacer(minLength: 0)
                }
                HStack(spacing: 6) {
                    TaskStateMark(state: task.status)
                    Text([task.project, task.label].compactMap { $0 }.joined(separator: " · "))
                        .font(.tot(.caption)).foregroundStyle(.secondary).lineLimit(1)
                    Spacer(minLength: 0)
                    if let first = task.workers.first {
                        Button(task.workers.count == 1 ? "Open thread" : "Open \(task.workers.count) threads", systemImage: "bubble.left.and.bubble.right") {
                            if task.workers.count == 1 { worker = first.reference } else { threads = true }
                        }
                        .accessibilityLabel(task.workers.count == 1 ? "Open thread for \(task.title)" : "Open \(task.workers.count) threads for \(task.title)")
                        .frame(width: 44, height: 44)
                    }
                    Button("Reply", systemImage: "arrowshape.turn.up.left") { store.reference(task) }
                        .disabled(store.connection?.canChat != true)
                        .accessibilityLabel("Reply about \(task.title)")
                        .frame(width: 44, height: 44)
                    Button("Details", systemImage: "ellipsis") { details = true }
                        .accessibilityLabel("Task details for \(task.title)")
                        .frame(width: 44, height: 44)
                }
                .font(.tot(.caption)).buttonStyle(.plain).labelStyle(.iconOnly)
                .foregroundStyle(.secondary).tint(.primary)
                .controlSize(.small)
            }
            .padding(14)
            .background(theme.card, in: .rect(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(theme.border) }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("tot.task-card.\(task.id)")
            .sheet(isPresented: $details) {
                NavigationStack {
                    TaskDetailView(taskID: taskID)
                        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { details = false } } }
                }.sheetSizing()
            }
            .sheet(item: $worker) { reference in
                NavigationStack {
                    WorkerThreadView(worker: reference)
                        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { worker = nil } } }
                }.sheetSizing()
            }
            .sheet(isPresented: $threads) {
                NavigationStack {
                    List(task.workers) { thread in
                        NavigationLink(value: thread.reference) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(thread.title)
                                Text(thread.status).font(.tot(.caption)).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .navigationTitle("Project threads")
                    .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { threads = false } } }
                }.sheetSizing()
            }
        }
    }
}
