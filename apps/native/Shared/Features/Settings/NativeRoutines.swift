import SwiftUI

/// Native Tot routines: the same `/api/routines` contracts as desktop Settings → Routines.
/// Chat creates routines; this page shows schedules and history, pauses, edits and deletes them.
struct NativeRoutines: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @State private var model = RoutinesModel()
    var routineID: String? = nil

    private var canChat: Bool { store.connection?.canChat == true }

    var body: some View {
        ZStack {
            if store.api == nil {
                ContentUnavailableView("Host unavailable", systemImage: "network.slash",
                                       description: Text("Reconnect to manage routines."))
            } else if let data = model.data {
                if let routineID { RoutineDetail(id: routineID) }
                else if data.routines.isEmpty { empty } else { list(data) }
            } else if let error = model.loadError {
                ContentUnavailableView {
                    Label("Routines unavailable", systemImage: "exclamationmark.circle")
                } description: { Text(error) } actions: {
                    Button("Try again") { Task { await model.load(store, force: true) } }
                }
            } else {
                SettingsLoading(label: "Loading routines")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { theme.background.ignoresSafeArea() }
        .navigationTitle(routineID.map { model.routine($0)?.title ?? "Routine" } ?? "Routines").inlineNavigationTitle()
        .toolbar {
            PhoneToolbarActions {
                Button { Task { await model.load(store, force: true) } } label: {
                    PhoneToolbarSymbol(title: "Refresh routines", name: "arrow.clockwise")
                }.disabled(model.loading)
                if canChat, routineID == nil {
                    Button { compose("Set up a routine that ") } label: {
                        PhoneToolbarSymbol(title: "New routine", name: "plus")
                    }
                }
            }
        }
        .task(id: store.connection?.deviceId) {
            async let context: Void = model.loadContext(store)
            await model.load(store, quiet: true)
            await context
            // Routines change from the conversation and their own runs; keep the open page current.
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                await model.load(store, quiet: true)
            }
        }
        .refreshable { await model.load(store, force: true) }
        .alert("Routines", isPresented: Binding(get: { model.failure != nil }, set: { if !$0 { model.failure = nil } })) {
            Button("OK", role: .cancel) { }
        } message: { Text(model.failure ?? "") }
        .environment(model)
    }

    private var empty: some View {
        List {
            Section {
                VStack(spacing: 8) {
                    Image(systemName: "calendar.badge.clock").font(.largeTitle).foregroundStyle(.secondary)
                    Text("No routines yet").font(.headline)
                    Text("Schedule work once or on a recurring basis.").font(.callout).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity).padding(.vertical, 12)
            }
            .listRowBackground(Color.clear)
            if canChat {
                Section("Ideas") {
                    ForEach(routineIdeas, id: \.0) { idea in
                        Button { compose(idea.1) } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(idea.0).foregroundStyle(theme.foreground)
                                Text(idea.1).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }
                    }
                }
                .listRowBackground(theme.card)
            }
        }
        .phoneListSurface()
    }

    private func list(_ data: RoutinesPayload) -> some View {
        List {
            Section {
                ForEach(data.routines) { routine in
                    NavigationLink { RoutineDetail(id: routine.id).environment(model) } label: { RoutineRow(routine: routine) }
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            if model.canWrite(store) {
                                Button {
                                    model.deleting = routine
                                } label: {
                                    Label("Delete", systemImage: "trash")
                                }
                                .tint(.red)
                            }
                        }
                        .swipeActions(edge: .leading) {
                            if model.canWrite(store), !routine.finishedOnce {
                                Button(routine.enabled ? "Pause" : "Resume", systemImage: routine.enabled ? "pause" : "play") {
                                    Task { await model.act(store, routine, ["action": routine.enabled ? "pause" : "resume"]) }
                                }
                                .tint(routine.enabled ? .orange : .gray)
                            }
                        }
                }
            } header: { Text("Your routines") } footer: {
                if let checked = NativeTimestampParser.parse(data.checkedAt) {
                    Text("Schedules and run history stay in Tot. Read \(checked, format: .relative(presentation: .named)).")
                }
            }
            .listRowBackground(theme.card)
        }
        .phoneListSurface()
        .confirmationDialog("Delete this routine?", isPresented: Binding(
            get: { model.deleting != nil }, set: { if !$0 { model.deleting = nil } }
        ), titleVisibility: .visible, presenting: model.deleting) { routine in
            Button("Delete \(routine.title)", role: .destructive) { Task { await model.act(store, routine, ["action": "delete"]) } }
        } message: { _ in Text("It stops running. Its past runs stay in Tot chat.") }
    }

    private func compose(_ text: String) {
        do { try store.insertPanelDraft(text); model.failure = "Added to your chat draft. Return to the conversation to finish it." }
        catch { model.failure = error.localizedDescription }
    }
}

private let routineIdeas = [
    ("One-time reminder", "Tomorrow at 9 AM, remind me once to review my priorities for the day."),
    ("Morning briefing", "Every weekday at 9 AM, send me my calendar for the day and anything in my email that needs a reply."),
    ("Open work check-in", "Every morning at 9 AM, summarize what changed in my projects yesterday and what is still open."),
    ("Pull request watch", "Every afternoon at 4 PM, tell me which of my pull requests are waiting on review or have failing checks."),
]

// MARK: - Shared page state

@MainActor @Observable
private final class RoutinesModel {
    var data: RoutinesPayload?
    var loadError: String?
    var failure: String?
    var loading = false
    var busy: Set<String> = []
    var deleting: RoutineRecord?
    /// The host accepts routine edits only from devices with full control access.
    var canEdit = false
    var personas: [String: String] = [:]
    var projects: [String: String] = [:]

    func canWrite(_ store: TotStore) -> Bool { store.connection?.scopes.contains("settings:write") == true }

    func routine(_ id: String) -> RoutineRecord? { data?.routines.first { $0.id == id } }

    func loadContext(_ store: TotStore) async {
        guard let api = store.api else { return }
        if let machines: MachinesPayload = try? await api.get("/api/machines") { canEdit = machines.host.canManageDevices }
        if let list: PersonaNames = try? await api.get(BackendClient.personasPath) {
            personas = Dictionary(list.personas.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        }
        if let list: ProjectNames = try? await api.get("/api/projects") {
            projects = Dictionary(list.projects.map { ($0.id, $0.title) }, uniquingKeysWith: { a, _ in a })
        }
    }

    func load(_ store: TotStore, force: Bool = false, quiet: Bool = false) async {
        guard let api = store.api else { return }
        if !quiet { loading = true }
        defer { loading = false }
        do {
            let path = "/api/routines?includeHistory=1"
            if data == nil, let cached: RoutinesPayload = await api.cachedSetting(path), cached.owner == "tot" { data = cached }
            let next: RoutinesPayload = try await api.setting("/api/routines?includeHistory=1\(force ? "&refresh=1" : "")", cacheAs: path)
            guard next.owner == "tot" else {
                throw TotError.message("Update the Tot host to use Tot-owned routines. T3 scheduled tasks are separate.")
            }
            data = next; loadError = nil
        } catch is CancellationError {
        } catch {
            if data == nil { loadError = error.localizedDescription } else if !quiet { failure = error.localizedDescription }
        }
    }

    @discardableResult
    func act(_ store: TotStore, _ routine: RoutineRecord, _ fields: [String: Any]) async -> Bool {
        guard let api = store.api else { return false }
        busy.insert(routine.id)
        defer { busy.remove(routine.id) }
        do {
            var body = fields
            body["id"] = routine.id
            try await api.post("/api/routines", body)
            await load(store, force: true, quiet: true)
            return true
        } catch {
            failure = error.localizedDescription
            return false
        }
    }

    func owner(_ routine: RoutineRecord) -> String {
        if let actAs = routine.actAs { return personas[actAs] ?? "/\(actAs)" }
        if let projectId = routine.projectId { return projects[projectId] ?? routine.projectTarget?.title ?? projectId }
        return "Tot"
    }
}

// MARK: - Row

private struct RoutineRow: View {
    @Environment(RoutinesModel.self) private var model
    @Environment(\.conversationTheme) private var theme
    let routine: RoutineRecord

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: routine.actAs != nil ? "theatermasks" : routine.projectId != nil ? "folder" : "calendar.badge.clock")
                .foregroundStyle(.secondary).frame(width: 32, height: 32)
                .background(theme.muted, in: .rect(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 4) {
                Text(routine.title).font(.body.weight(.medium))
                    .foregroundStyle(!routine.enabled && !routine.finishedOnce ? .secondary : theme.foreground)
                Text(routine.timingLine(owner: model.owner(routine))).font(.caption).foregroundStyle(.secondary)
                Text(routine.prompt).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                HStack(spacing: 6) {
                    RunStatusChip(status: routine.lastRunStatus)
                    if let at = routine.lastRunAt.flatMap(NativeTimestampParser.parse) {
                        Text(at, format: .relative(presentation: .named)).font(.caption).foregroundStyle(.secondary)
                    }
                    if model.busy.contains(routine.id) { ProgressView().controlSize(.mini) }
                }
                if let error = routine.lastError {
                    Text(error).font(.caption).foregroundStyle(theme.destructive).lineLimit(3)
                }
            }
        }
        .padding(.vertical, 2)
    }
}

private struct RunStatusChip: View {
    @Environment(\.conversationTheme) private var theme
    let status: String
    var body: some View {
        let tone: Color = switch status {
        case "succeeded": theme.settled
        case "failed": theme.destructive
        case "skipped": theme.waiting
        case "running", "pending": theme.foreground
        default: .secondary
        }
        Text(runLabel(status)).font(.caption.weight(.medium)).foregroundStyle(tone)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(tone.opacity(0.12), in: .capsule)
    }
}

// MARK: - Detail

private struct RoutineDetail: View {
    @Environment(TotStore.self) private var store
    @Environment(RoutinesModel.self) private var model
    @Environment(\.conversationTheme) private var theme
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var editing = false
    @State private var confirmDelete = false
    @State private var confirmRun = false
    @State private var runVersion = ""

    var body: some View {
        Group {
            if let routine = model.routine(id) { content(routine) }
            else { ContentUnavailableView("Routine removed", systemImage: "calendar.badge.minus") }
        }
        .background { theme.background.ignoresSafeArea() }
        .navigationTitle(model.routine(id)?.title ?? "Routine").inlineNavigationTitle()
    }

    private func content(_ routine: RoutineRecord) -> some View {
        let canWrite = model.canWrite(store)
        let busy = model.busy.contains(routine.id)
        return List {
            Section {
                if !routine.finishedOnce {
                    PhoneToggle(isOn: Binding(get: { routine.enabled }, set: { on in
                        Task { await model.act(store, routine, ["action": on ? "resume" : "pause"]) }
                    })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(routine.enabled ? "Active" : "Paused")
                            if let next = routine.nextLine { Text(next).font(.caption).foregroundStyle(.secondary) }
                        }
                    }
                    .disabled(!canWrite || busy)
                }
                if let version = routine.runVersion, routine.schedule.type != "event", store.connection?.fullControl == true {
                    Button("Run now", systemImage: "play") { runVersion = version; confirmRun = true }
                        .disabled(busy || ["running", "pending", "unconfirmed"].contains(routine.lastRunStatus))
                        .confirmationDialog("Run \(routine.title) once?", isPresented: $confirmRun, titleVisibility: .visible) {
                            Button("Run now") {
                                Task { await model.act(store, routine, ["action": "run", "runVersion": runVersion,
                                                                        "clientRequestId": UUID().uuidString]) }
                            }
                        } message: {
                            Text("This uses the saved instructions and leaves the schedule unchanged.")
                        }
                }
                LabeledContent("Schedule", value: routine.schedule.cadence(timeZone: routine.timeZone))
                LabeledContent(routine.projectId != nil ? "Project" : "Runs as", value: model.owner(routine))
                LabeledContent("Time zone", value: routine.timeZone)
                LabeledContent("Last run") {
                    HStack(spacing: 6) {
                        RunStatusChip(status: routine.lastRunStatus)
                        if let at = routine.lastRunAt.flatMap(NativeTimestampParser.parse) {
                            Text(at, format: .relative(presentation: .named)).font(.caption)
                        }
                    }
                }
                if let error = routine.lastError { Text(error).font(.callout).foregroundStyle(theme.destructive) }
            }
            .listRowBackground(theme.card)

            Section("Instructions") {
                Text(routine.prompt).font(.callout).textSelection(.enabled)
            }
            .listRowBackground(theme.card)

            Section {
                let runs = model.data?.histories?[routine.id] ?? []
                if runs.isEmpty {
                    Text("No runs yet.").foregroundStyle(.secondary)
                } else {
                    ForEach(runs.prefix(8)) { run in RunRow(run: run, timeZone: routine.timeZone) }
                }
            } header: { Text("History") } footer: {
                Text(routine.projectId != nil
                     ? "Tot coordinates a separate project worker for each occurrence. Run finished means its result reached Tot chat; read the outcome for review or delivery work still needed."
                     : "Run finished means the provider completed. Read its outcome for blocked or unfinished work.")
            }
            .listRowBackground(theme.card)

            if canWrite {
                Section {
                    if model.canEdit {
                        Button("Edit routine", systemImage: "pencil") { editing = true }.disabled(busy)
                    }
                    Button("Delete routine", systemImage: "trash", role: .destructive) { confirmDelete = true }.disabled(busy)
                } footer: {
                    if !model.canEdit { Text("Editing a routine needs full control access. Ask Tot in chat to change it.") }
                    else { Text("Ask Tot in chat to change who runs this routine.") }
                }
                .listRowBackground(theme.card)
            }
        }
        .phoneListSurface()
        .refreshable { await model.load(store, force: true) }
        .sheet(isPresented: $editing) { RoutineEditor(routine: routine).environment(model).phoneDrawerSurface() }
        .confirmationDialog("Delete this routine?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete \(routine.title)", role: .destructive) {
                Task { if await model.act(store, routine, ["action": "delete"]) { dismiss() } }
            }
        } message: { Text("It stops running. Its past runs stay in Tot chat.") }
    }
}

private struct RunRow: View {
    @Environment(\.conversationTheme) private var theme
    let run: RoutineRun
    let timeZone: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Circle().fill(run.status == "succeeded" ? theme.settled : run.status == "failed" ? theme.destructive : Color.secondary.opacity(0.5))
                    .frame(width: 7, height: 7)
                if let at = NativeTimestampParser.parse(run.scheduledFor) {
                    Text(at.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: TimeZone(identifier: timeZone) ?? .current)))
                        .font(.callout)
                }
                Text(runLabel(run.status)).font(.callout).foregroundStyle(.secondary)
            }
            if let error = run.error { Text(error).font(.caption).foregroundStyle(theme.destructive) }
            if let outcome = run.outcome {
                DisclosureGroup(outcome.delivered == true ? "Outcome sent to Tot chat" : "Outcome awaiting chat delivery") {
                    Text(outcome.text).font(.caption).textSelection(.enabled)
                }
                .font(.caption)
            } else if run.actAs != nil, run.status == "succeeded" {
                Text("This older run has no saved outcome here. Its reply was recorded in Tot chat.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
    }
}

// MARK: - Editor

/// Edits name, instructions, schedule and time zone. Only changed fields are sent, as on desktop.
private struct RoutineEditor: View {
    @Environment(TotStore.self) private var store
    @Environment(RoutinesModel.self) private var model
    @Environment(\.conversationTheme) private var theme
    @Environment(\.dismiss) private var dismiss
    let routine: RoutineRecord
    @State private var title: String
    @State private var prompt: String
    @State private var zone: String
    @State private var kind: String
    @State private var runAt: Date
    @State private var amount: Int
    @State private var unit: IntervalUnit
    @State private var timeOfDay: Date
    @State private var weekdays: Set<Int>
    @State private var saving = false
    @State private var confirmDiscard = false

    init(routine: RoutineRecord) {
        self.routine = routine
        let schedule = routine.schedule
        let tz = TimeZone(identifier: routine.timeZone) ?? .current
        _title = State(initialValue: routine.title)
        _prompt = State(initialValue: routine.prompt)
        _zone = State(initialValue: routine.timeZone)
        _kind = State(initialValue: schedule.type)
        let upcoming = routine.nextRunAt.flatMap(NativeTimestampParser.parse).flatMap { $0 > .now ? $0 : nil }
        let fallback = Date(timeIntervalSince1970: (Date.now.timeIntervalSince1970 / 3600).rounded(.up) * 3600 + 3600)
        _runAt = State(initialValue: schedule.runAt.flatMap(NativeTimestampParser.parse) ?? upcoming ?? fallback)
        let parts = IntervalUnit.parts(schedule.everyMs ?? 3_600_000)
        _amount = State(initialValue: parts.0)
        _unit = State(initialValue: parts.1)
        _timeOfDay = State(initialValue: Self.clock(schedule.timeOfDay ?? "09:00", in: tz))
        _weekdays = State(initialValue: Set((schedule.weekdays?.isEmpty == false ? schedule.weekdays! : Array(0...6)).map { $0 % 7 }))
    }

    private var tz: TimeZone? { TimeZone(identifier: zone.trimmingCharacters(in: .whitespaces)) }
    private var editableKind: Bool { ["once", "interval", "fixed_time"].contains(routine.schedule.type) }

    private var resolved: [String: Any] {
        switch kind {
        case "once":
            return ["type": "once", "runAt": runAt.formatted(.iso8601)]
        case "interval":
            return ["type": "interval", "everyMs": amount * unit.ms]
        case "fixed_time":
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = tz ?? .current
            let c = calendar.dateComponents([.hour, .minute], from: timeOfDay)
            var value: [String: Any] = ["type": "fixed_time", "timeOfDay": String(format: "%02d:%02d", c.hour ?? 9, c.minute ?? 0)]
            if weekdays.count < 7 { value["weekdays"] = weekdays.sorted() }
            if routine.schedule.type == "fixed_time", let missed = routine.schedule.missed { value["missed"] = missed }
            return value
        default:
            return routine.schedule.dictionary
        }
    }

    private var sameSchedule: Bool {
        if kind != routine.schedule.type { return false }
        switch kind {
        case "once":
            guard let original = routine.schedule.runAt.flatMap(NativeTimestampParser.parse) else { return false }
            return abs(original.timeIntervalSince(runAt)) < 1
        case "interval": return amount * unit.ms == routine.schedule.everyMs ?? -1
        case "fixed_time":
            let next = resolved
            let originalDays = Set((routine.schedule.weekdays ?? []).map { $0 % 7 })
            let nextDays = Set((next["weekdays"] as? [Int]) ?? [])
            return next["timeOfDay"] as? String == routine.schedule.timeOfDay
                && (originalDays.count == 7 ? [] : originalDays) == nextDays
        default: return true
        }
    }

    private var changes: [String: Any] {
        var out: [String: Any] = [:]
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if name != routine.title { out["title"] = name }
        if prompt != routine.prompt { out["prompt"] = prompt }
        let z = zone.trimmingCharacters(in: .whitespaces)
        if z != routine.timeZone { out["timeZone"] = z }
        if !sameSchedule { out["schedule"] = resolved }
        return out
    }

    private var problem: String? {
        if title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Give the routine a name." }
        if prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Add instructions for the routine." }
        if tz == nil { return "Choose a valid time zone, such as America/Phoenix." }
        if kind == "once", !sameSchedule, runAt <= .now { return "The run time has passed. Choose a time in the future." }
        if kind == "interval", amount < 1 || amount * unit.ms > 366 * 86_400_000 { return "Repeat every 1 minute to 366 days, in whole units." }
        if kind == "fixed_time", weekdays.isEmpty { return "Choose at least one day." }
        return nil
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Name") { TextField("Routine name", text: $title) }
                    .listRowBackground(theme.card)
                Section("Instructions") {
                    TextEditor(text: $prompt).frame(minHeight: 140).font(.callout).scrollContentBackground(.hidden)
                }
                .listRowBackground(theme.card)
                Section {
                    if editableKind {
                        Picker("Repeats", selection: $kind) {
                            Text("Once").tag("once")
                            Text("Every…").tag("interval")
                            Text("At a time of day").tag("fixed_time")
                        }
                        switch kind {
                        case "once":
                            DatePicker("Runs at", selection: $runAt, in: Date.now..., displayedComponents: [.date, .hourAndMinute])
                                .environment(\.timeZone, tz ?? .current)
                        case "interval":
                            Stepper(value: $amount, in: 1...unit.max) { Text("Every \(amount)") }
                            Picker("Unit", selection: $unit) {
                                ForEach(IntervalUnit.allCases, id: \.self) { Text(amount == 1 ? $0.singular : $0.plural).tag($0) }
                            }
                            .onChange(of: unit) { _, next in amount = min(amount, next.max) }
                        default:
                            DatePicker("Time", selection: $timeOfDay, displayedComponents: .hourAndMinute)
                                .environment(\.timeZone, tz ?? .current)
                            WeekdayPicker(selection: $weekdays)
                        }
                    } else {
                        LabeledContent("Schedule", value: routine.schedule.cadence(timeZone: routine.timeZone))
                    }
                } header: { Text("Schedule") } footer: {
                    if !editableKind { Text("Ask Tot in chat to change this trigger.") }
                }
                .listRowBackground(theme.card)
                Section {
                    TextField("America/Phoenix", text: $zone).secretEntry()
                } header: { Text("Time zone") } footer: {
                    Text(problem ?? "Runs keep using \(model.owner(routine)). Ask Tot in chat to change who runs this routine.")
                        .foregroundStyle(problem == nil ? Color.secondary : theme.destructive)
                }
                .listRowBackground(theme.card)
            }
            .phoneListSurface()
            .dismissKeyboardOnScroll()
            .navigationTitle("Edit routine").inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { if changes.isEmpty { dismiss() } else { confirmDiscard = true } }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else {
                        Button("Save") {
                            Task {
                                saving = true
                                var body = changes
                                body["action"] = "update"
                                if await model.act(store, routine, body) { dismiss() }
                                saving = false
                            }
                        }
                        .disabled(problem != nil || changes.isEmpty)
                    }
                }
            }
            .confirmationDialog("Discard changes?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Discard changes", role: .destructive) { dismiss() }
            }
        }
        .interactiveDismissDisabled(saving || !changes.isEmpty)
    }

    private static func clock(_ value: String, in tz: TimeZone) -> Date {
        let parts = value.split(separator: ":").compactMap { Int($0) }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = tz
        return calendar.date(bySettingHour: parts.first ?? 9, minute: parts.dropFirst().first ?? 0, second: 0, of: .now) ?? .now
    }
}

private struct WeekdayPicker: View {
    @Binding var selection: Set<Int>
    private let order = [1, 2, 3, 4, 5, 6, 0]
    var body: some View {
        HStack(spacing: 6) {
            ForEach(order, id: \.self) { day in
                let on = selection.contains(day)
                Button {
                    if on { selection.remove(day) } else { selection.insert(day) }
                } label: {
                    Text(Calendar.current.veryShortWeekdaySymbols[day])
                        .font(.callout.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .foregroundStyle(on ? Color(uiColor: .systemBackground) : Color.primary)
                        .background(on ? Color.primary : Color.secondary.opacity(0.15), in: .circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Calendar.current.weekdaySymbols[day])
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(.vertical, 4)
    }
}

private enum IntervalUnit: String, CaseIterable {
    case minutes, hours, days
    var ms: Int { switch self { case .minutes: 60_000; case .hours: 3_600_000; case .days: 86_400_000 } }
    var max: Int { 366 * 86_400_000 / ms }
    var singular: String { switch self { case .minutes: "minute"; case .hours: "hour"; case .days: "day" } }
    var plural: String { rawValue }
    static func parts(_ everyMs: Int) -> (Int, IntervalUnit) {
        for unit in allCases.reversed() where everyMs >= unit.ms && everyMs % unit.ms == 0 { return (everyMs / unit.ms, unit) }
        return (Swift.max(1, everyMs / 60_000), .minutes)
    }
}

// MARK: - Host contracts

private struct RoutineSchedule: Decodable, Sendable {
    let type: String
    let runAt: String?
    let everyMs: Int?
    let timeOfDay: String?
    let weekdays: [Int]?
    let missed: String?
    let event: String?
    let repository: String?
    let branch: String?
    let taskId: String?
    let maxRunsPerDay: Int?
    let instanceId: String?
    let windowId: String?
    let delayMinutes: Int?

    /// The saved schedule as the host expects it back.
    var dictionary: [String: Any] {
        var out: [String: Any] = ["type": type]
        let pairs: [(String, Any?)] = [
            ("runAt", runAt), ("everyMs", everyMs), ("timeOfDay", timeOfDay), ("weekdays", weekdays), ("missed", missed),
            ("event", event), ("repository", repository), ("branch", branch), ("taskId", taskId),
            ("maxRunsPerDay", maxRunsPerDay), ("instanceId", instanceId), ("windowId", windowId), ("delayMinutes", delayMinutes),
        ]
        for (key, value) in pairs { if let value { out[key] = value } }
        return out
    }

    /// Mirrors desktop `cadence`.
    @MainActor func cadence(timeZone: String) -> String {
        let tz = TimeZone(identifier: timeZone) ?? .current
        switch type {
        case "provider_reset":
            let delay = delayMinutes ?? 0
            return "\(instanceId ?? "Provider") · \(delay > 0 ? "\(delay) min after" : "At") \(windowId ?? "limit") reset"
        case "event":
            return [event?.replacingOccurrences(of: "-", with: " ").capitalizedFirst ?? "Event", "\(maxRunsPerDay ?? 1)/day", repository, branch]
                .compactMap { $0 }.joined(separator: " · ")
        case "once":
            guard let at = runAt.flatMap(NativeTimestampParser.parse) else { return "Once" }
            return "Once · " + at.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: tz))
        case "interval":
            return every(everyMs ?? 0)
        case "fixed_time":
            return "\(days) · \(clock(tz))"
        default:
            return type.replacingOccurrences(of: "_", with: " ").capitalizedFirst
        }
    }

    private var days: String {
        guard let weekdays, !weekdays.isEmpty, weekdays.count != 7 else { return "Daily" }
        let set = Set(weekdays.map { $0 % 7 })
        if set == [1, 2, 3, 4, 5] { return "Weekdays" }
        if set == [0, 6] { return "Weekends" }
        let names = Calendar.current.shortWeekdaySymbols
        return [1, 2, 3, 4, 5, 6, 0].filter(set.contains).map { names[$0] }.joined(separator: ", ")
    }

    private func clock(_ tz: TimeZone) -> String {
        let parts = (timeOfDay ?? "09:00").split(separator: ":").compactMap { Int($0) }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = tz
        guard let date = calendar.date(bySettingHour: parts.first ?? 0, minute: parts.dropFirst().first ?? 0, second: 0, of: .now) else {
            return timeOfDay ?? ""
        }
        return date.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: tz))
    }

    private func every(_ ms: Int) -> String {
        let minutes = Int((Double(ms) / 60_000).rounded())
        if minutes < 1 { return "Every \(ms / 1000) seconds" }
        if minutes < 60 { return minutes == 1 ? "Every minute" : "Every \(minutes) minutes" }
        if minutes < 1440 {
            return minutes % 60 == 0 ? (minutes == 60 ? "Every hour" : "Every \(minutes / 60) hours") : "Every \(minutes) minutes"
        }
        if minutes % 1440 == 0 { return minutes == 1440 ? "Every day" : "Every \(minutes / 1440) days" }
        return minutes % 60 == 0 ? "Every \(minutes / 60) hours" : "Every \(minutes) minutes"
    }
}

private struct RoutineRecord: Decodable, Identifiable, Sendable {
    struct Target: Decodable, Sendable { let title: String? }
    let id: String
    let runVersion: String?
    let title: String
    let prompt: String
    let timeZone: String
    let schedule: RoutineSchedule
    let enabled: Bool
    let nextRunAt: String?
    let lastRunAt: String?
    let lastRunStatus: String
    let lastError: String?
    let actAs: String?
    let projectId: String?
    let projectTarget: Target?

    var finishedOnce: Bool {
        schedule.type == "once" && nextRunAt == nil && ["succeeded", "failed", "cancelled", "skipped"].contains(lastRunStatus)
    }

    @MainActor var nextLine: String? {
        guard enabled, schedule.type != "once", let next = nextRunAt.flatMap(NativeTimestampParser.parse) else { return nil }
        let tz = TimeZone(identifier: timeZone) ?? .current
        if next.timeIntervalSinceNow <= 0 { return "Due now" }
        if next.timeIntervalSinceNow < 3600 { return "Next in \(Int((next.timeIntervalSinceNow / 60).rounded())) min" }
        return "Next " + next.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: tz))
    }

    @MainActor func timingLine(owner: String) -> String {
        var parts = [schedule.cadence(timeZone: timeZone)]
        if let next = nextLine { parts.append(next) } else if !enabled && !finishedOnce { parts.append("Paused") }
        if timeZone != TimeZone.current.identifier { parts.append(timeZone) }
        parts.append("\(projectId != nil ? "Project" : "Runs as") \(owner)")
        return parts.joined(separator: " · ")
    }
}

private struct RoutineRun: Decodable, Identifiable, Sendable {
    struct Outcome: Decodable, Sendable { let text: String; let delivered: Bool? }
    let id: String
    let scheduledFor: String
    let status: String
    let error: String?
    let actAs: String?
    let outcome: Outcome?
}

private struct RoutinesPayload: Decodable, Sendable {
    let owner: String?
    let checkedAt: String
    let histories: [String: [RoutineRun]]?
    let routines: [RoutineRecord]

    enum CodingKeys: String, CodingKey { case owner, checkedAt, histories, routines }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        owner = try? c.decodeIfPresent(String.self, forKey: .owner)
        checkedAt = (try? c.decode(String.self, forKey: .checkedAt)) ?? ""
        routines = try c.decode([Lossy<RoutineRecord>].self, forKey: .routines).compactMap(\.value)
        histories = (try? c.decodeIfPresent([String: [Lossy<RoutineRun>]].self, forKey: .histories))?
            .mapValues { $0.compactMap(\.value) }
    }
}

private struct MachinesPayload: Decodable, Sendable {
    struct Host: Decodable, Sendable { let canManageDevices: Bool }
    let host: Host
}
private struct PersonaNames: Decodable, Sendable {
    struct Row: Decodable, Sendable { let id: String; let name: String }
    let personas: [Row]
}
private struct ProjectNames: Decodable, Sendable {
    struct Row: Decodable, Sendable { let id: String; let title: String }
    let projects: [Row]
}

private func runLabel(_ status: String) -> String {
    switch status {
    case "never": "Not run yet"
    case "pending": "Starting"
    case "unconfirmed": "Unconfirmed"
    case "running": "Running"
    case "succeeded": "Run finished"
    case "failed": "Failed"
    case "cancelled": "Cancelled before starting"
    case "skipped": "Missed"
    default: status.capitalizedFirst
    }
}

private extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}
