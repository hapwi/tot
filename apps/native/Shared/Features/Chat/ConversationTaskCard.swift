import SwiftUI

struct ConversationTaskCard: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let taskID: String
    @State private var details = false
    @State private var worker: WorkerReference?
    @State private var threads = false
    @State private var expanded = false

    /// Web `OutcomeCard`: project and title with the task's status; what changed and its links
    /// stay folded, so the card does not repeat the reply above it.
    var body: some View {
        if let task = store.tasks.first(where: { $0.id == taskID }) {
            let named = task.project?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let project = named.isEmpty ? nil : named
            let changed = task.outcomeChanged
            let links = task.pullRequests.prefix(3).filter { URL(string: $0.url)?.scheme == "https" }
            let foldable = changed != nil || !links.isEmpty
            VStack(alignment: .leading, spacing: 8) {
                if foldable {
                    Button { expanded.toggle() } label: { titleRow(task, project: project, foldable: true) }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Result details for \(task.title)")
                        .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                } else {
                    titleRow(task, project: project, foldable: false).accessibilityElement(children: .combine)
                }
                HStack(spacing: 6) {
                    // Without a project icon the title already carries the state mark.
                    if project != nil, task.projectId != nil { TaskStateMark(state: task.status) }
                    Text([task.outcomeStatus, task.outcomeShipment].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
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
                if expanded && foldable {
                    Divider()
                    if let changed {
                        Text(changed).font(.tot(.footnote)).foregroundStyle(.secondary).textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    ForEach(links) { pull in
                        Link(destination: URL(string: pull.url)!) {
                            Label { Text(verbatim: "#\(pull.number) \(pull.title ?? pull.repository)") } icon: { Image(systemName: "arrow.triangle.pull") }
                                .font(.tot(.footnote)).lineLimit(1).frame(minHeight: 44, alignment: .leading)
                        }
                        .accessibilityLabel("Pull request \(pull.title ?? "\(pull.repository) #\(pull.number)")")
                    }
                }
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

    private func titleRow(_ task: TaskSummary, project: String?, foldable: Bool) -> some View {
        HStack(alignment: .top, spacing: 10) {
            if project != nil, task.projectId != nil { ProjectIconView(projectId: task.projectId) }
            else { TaskStateMark(state: task.status).frame(width: 18, height: 18) }
            Text("\(Text(verbatim: project.map { "\($0) · " } ?? "").foregroundStyle(theme.mutedForeground))\(Text(verbatim: task.title))")
                .font(.tot(.subheadline, weight: .medium)).multilineTextAlignment(.leading)
                .lineLimit(expanded ? nil : 2)
            Spacer(minLength: 0)
            if foldable {
                Image(systemName: "chevron.right").imageScale(.small).foregroundStyle(.secondary)
                    .rotationEffect(.degrees(expanded ? 90 : 0)).padding(.top, 3)
                    .accessibilityHidden(true)
            }
        }
        .contentShape(.rect)
    }
}
