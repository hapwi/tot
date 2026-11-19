import SwiftUI

struct TasksView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @State private var query = ""

    private enum Destination: Hashable { case workers }
    private enum Filter: String, CaseIterable { case active = "Active", queued = "Up next", finished = "Done" }
    @State private var filter: Filter = .active
    @State private var clearing = false

    var body: some View {
        let active = store.tasks.filter { task in
            guard task.dismissedAt == nil else { return false }
            switch filter {
            case .finished: return task.finished
            case .queued: return !task.finished && task.state == "queued"
            case .active: return task.isActiveTask
            }
        }
        let filtered = active.filter { query.isEmpty || $0.title.localizedStandardContains(query) || ($0.project ?? "").localizedStandardContains(query) }
        List {
            if query.isEmpty {
                Section {
                    NavigationLink { HostPanelView(panel: .routines) } label: { Label("Schedules", systemImage: "calendar.badge.clock") }
                    NavigationLink(value: Destination.workers) { Label("Worker threads", systemImage: "person.2") }
                }.listRowBackground(theme.card)
            }
            Section {
                Picker("Task status", selection: $filter) {
                    ForEach(Filter.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }.pickerStyle(.segmented)
            }.listRowBackground(theme.card)
            Section {
                ForEach(filtered) { task in NavigationLink(value: task) { TaskRow(task: task) } }
            }.listRowBackground(theme.card)
            if filtered.isEmpty {
                Group {
                    if query.isEmpty { ContentUnavailableView(filter == .finished ? "No finished tasks" : filter == .queued ? "Nothing queued" : "No active tasks", systemImage: "checkmark.circle") }
                    else { ContentUnavailableView.search(text: query) }
                }.listRowBackground(Color.clear).listRowSeparator(.hidden)
            }
            if filter == .finished && !active.isEmpty && query.isEmpty && store.connection?.scopes.contains("settings:write") == true {
                Button("Clear finished history", role: .destructive) { clearing = true }.listRowBackground(theme.card)
            }
        }.phoneListSurface()
        .confirmationDialog("Clear finished task history on this host?", isPresented: $clearing) {
            Button("Clear history", role: .destructive) {
                Task {
                    do { guard let api = store.api else { return }; try await api.post("/api/tasks/history", [:]); try await store.refresh() }
                    catch { store.error = error.localizedDescription }
                }
            }
        }
        .toolbar {
            PhoneToolbarActions {
                Button {
                    do { try store.insertPanelDraft("I'd like you to ") } catch { store.error = error.localizedDescription }
                } label: { PhoneToolbarSymbol(title: "Add a task", name: "plus") }.disabled(store.connection?.canChat != true || store.draft.pending != nil)
            }
        }
        .searchable(text: $query, prompt: "Search tasks or projects")
        .navigationTitle("Tasks")
        .navigationDestination(for: Destination.self) { _ in ThreadsView() }
        .navigationDestination(for: TaskSummary.self) { TaskDetailView(taskID: $0.id) }
        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
        .refreshable { do { try await store.refresh() } catch { store.error = error.localizedDescription } }
    }
}
