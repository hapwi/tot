import SwiftUI

/// Native project management: the same `/api/projects*` contracts as desktop Settings → Projects.
struct NativeProjects: View {
    enum Entry {
        case all, add, settings(String), remove(String)
    }
    var entry: Entry = .all
    @State private var openedEntry = false

    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @Environment(\.openURL) private var openURL
    @State private var view: ProjectsPayload?
    @State private var history: EarlierWork?
    @State private var home: String?
    @State private var loadError: String?
    @State private var failure: String?
    @State private var notice: String?
    @State private var busy = false
    @State private var working: String?
    @State private var adding = false
    @State private var connecting = false
    @State private var cleaning: ProjectFolder?
    @State private var deleting: ProjectInspection?
    @State private var disconnecting = false

    private var canWrite: Bool { store.connection?.scopes.contains("settings:write") == true }

    var body: some View {
        ZStack {
            if store.api == nil || store.phase == "Pairing required" {
                ContentUnavailableView("Host unavailable", systemImage: "network.slash",
                                       description: Text("Reconnect to manage projects."))
            } else if let projects = view?.projects ?? store.api?.projectFolders.rows {
                list(projects, details: view)
            } else if let loadError {
                ContentUnavailableView {
                    Label("Projects unavailable", systemImage: "exclamationmark.circle")
                } description: { Text(loadError) } actions: {
                    Button("Try again") { Task { await load() } }
                }
            } else {
                SettingsLoading(label: "Loading projects")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { theme.background.ignoresSafeArea() }
        .navigationTitle("Projects").inlineNavigationTitle()
        .toolbar {
            if canWrite {
                PhoneToolbarActions {
                    Button { adding = true } label: { PhoneToolbarSymbol(title: "Add project", name: "plus") }
                        .disabled(busy)
                }
            }
        }
        .task(id: store.connection?.deviceId) {
            await load()
            guard !openedEntry, !Task.isCancelled, view?.ready == true else { return }
            openedEntry = true
            switch entry {
            case .add where canWrite: adding = true
            case .remove(let id) where canWrite:
                if let project = view?.projects.first(where: { $0.id == id && !$0.remote }) {
                    await inspect(project)
                }
            default: break
            }
        }
        .refreshable { await load() }
        .sheet(isPresented: $adding) {
            AddProjectSheet(hostReady: view?.ready == true && canWrite) { workspaceRoot, title in
                guard canWrite, view?.ready == true, let api = store.api else { throw TotError.message("Reconnect to add a project.") }
                try await api.post("/api/projects/add", ["workspaceRoot": workspaceRoot, "title": title])
                await load()
            }.phoneDrawerSurface()
        }
        .sheet(isPresented: $connecting) {
            ConnectT3Sheet(initial: importState.endpoint ?? ProjectImportState.defaultEndpoint) { endpoint in
                guard let api = store.api else { throw TotError.message("Reconnect to the host first.") }
                let result: ConnectResult = try await api.postResult("/api/projects/import/connect", ["endpoint": endpoint])
                guard let url = URL(string: result.url), ["https", "http"].contains(url.scheme ?? "") else {
                    throw TotError.message("The host returned an invalid approval address.")
                }
                openURL(url)
            } refresh: { await load() }.phoneDrawerSurface()
        }
        .sheet(item: $deleting) { inspection in
            DeleteProjectSheet(inspection: inspection) { typed in
                try await store.api?.post("/api/projects/delete", ["projectId": inspection.projectId, "confirmTitle": typed])
                await load()
            }.phoneDrawerSurface()
        }
        .confirmationDialog("Clean project storage?", isPresented: Binding(
            get: { cleaning != nil }, set: { if !$0 { cleaning = nil } }
        ), titleVisibility: .visible, presenting: cleaning) { project in
            Button("Clean storage") { Task { await clean(project) } }
        } message: { project in
            Text("Removes \(project.title)’s finished worktrees that your retention rules don’t keep. Project files and threads stay.")
        }
        .confirmationDialog("Disconnect T3 Code?", isPresented: $disconnecting, titleVisibility: .visible) {
            Button("Disconnect", role: .destructive) {
                run("T3 Code could not be disconnected.") { try await store.api?.post("/api/projects/import/disconnect", [:]) }
            }
        } message: {
            let count = view?.projects.count ?? 0
            Text("Tot forgets its read-only access to T3 Code. \(count > 0 ? "Your \(plural(count, "project")) stay. " : "")Earlier runs keep their references.")
        }
        .alert("Projects", isPresented: Binding(get: { failure != nil || notice != nil }, set: { if !$0 { failure = nil; notice = nil } })) {
            Button("OK", role: .cancel) { }
        } message: { Text(failure ?? notice ?? "") }
    }

    private var importState: ProjectImportState { ProjectImportState(source: view?.importSource, result: view?.importResult) }

    @ViewBuilder private func list(_ projects: [ProjectFolder], details: ProjectsPayload?) -> some View {
        List {
            FleetSettingsLink(title: "Manage project workspaces", page: .projects)
            Section {
                if let error = details?.error ?? loadError {
                    Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(theme.waiting).font(.callout)
                }
                if details?.ready == false, details?.error == nil, projects.isEmpty {
                    Text("Connect the project backend on your Tot host to see repositories here.")
                        .font(.callout).foregroundStyle(.secondary)
                } else if details?.ready == true, projects.isEmpty {
                    if canWrite {
                        Button { adding = true } label: {
                            Label("Add a repository folder from this host", systemImage: "folder.badge.plus")
                        }
                    } else {
                        Text("No projects yet.").foregroundStyle(.secondary)
                    }
                }
                ForEach(projects) { project in
                    if case .settings(let id) = entry, id == project.id {
                        row(project, ready: details?.ready == true)
                        if let path = project.remoteWorkspaceRoot ?? project.workspaceRoot {
                            Text(path).font(.caption.monospaced()).textSelection(.enabled)
                        }
                    } else if case .settings = entry {
                        EmptyView()
                    } else {
                        row(project, ready: details?.ready == true)
                    }
                }
            } header: { Text("Repositories") } footer: {
                if !canWrite { Text("This device can view projects. Pair with settings access to change them.") }
            }
            .listRowBackground(theme.card)

            if let details { importSection(details) }
        }
        .phoneListSurface()
    }

    private func row(_ project: ProjectFolder, ready: Bool) -> some View {
        HStack(spacing: 12) {
            ProjectIconView(projectId: project.id)
                .frame(width: 32, height: 32)
                .background(theme.muted, in: .rect(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(project.title).font(.body.weight(.medium)).lineLimit(1)
                    if project.remote {
                        Text("Remote").font(.caption2.weight(.medium)).foregroundStyle(.secondary)
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(theme.muted, in: .capsule)
                    }
                }
                Text(project.remote ? (project.remoteWorkspaceRoot ?? "On another computer") : shortPath(project.workspaceRoot ?? "", home: home)).font(.caption.monospaced()).foregroundStyle(.secondary)
                    .lineLimit(2).truncationMode(.middle)
            }
            Spacer(minLength: 0)
            if working == project.id {
                ProgressView()
            } else if canWrite, !project.remote {
                Menu {
                    Button("Clean storage", systemImage: "externaldrive.badge.minus") { cleaning = project }
                    Divider()
                    Button("Delete project…", systemImage: "trash", role: .destructive) { Task { await inspect(project) } }
                } label: {
                    Image(systemName: "ellipsis.circle").font(.title3).foregroundStyle(.secondary)
                        .frame(minWidth: 44, minHeight: 44)
                }
                .disabled(busy || working != nil || !ready)
                .accessibilityLabel("Manage \(project.title)")
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private func importSection(_ view: ProjectsPayload) -> some View {
        let state = importState
        Section {
            HStack(spacing: 12) {
                Image(systemName: "square.and.arrow.down").foregroundStyle(.secondary)
                    .frame(width: 32, height: 32).background(theme.muted, in: .rect(cornerRadius: 8))
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text("T3 Code").font(.body.weight(.medium))
                        Text(state.badge).font(.caption2.weight(.medium))
                            .foregroundStyle(state.warn ? theme.waiting : .secondary)
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(theme.muted, in: .capsule)
                    }
                    Text(state.summary).font(.caption).foregroundStyle(.secondary)
                }
            }
            .accessibilityElement(children: .combine)
            if canWrite {
                if state.canImport {
                    Button("Import again", systemImage: "arrow.clockwise") {
                        run("Projects could not be imported.") { try await store.api?.post("/api/projects/import", [:]) }
                    }.disabled(busy || !view.ready)
                } else {
                    Button(state.connectLabel, systemImage: "link") { connecting = true }.disabled(busy || !view.ready)
                }
                if state.canDisconnect {
                    Button("Disconnect…", systemImage: "link.badge.minus", role: .destructive) { disconnecting = true }.disabled(busy)
                }
            }
            if let unavailable = state.last?.unavailable, !unavailable.isEmpty {
                DisclosureGroup("\(plural(unavailable.count, "folder")) not imported") {
                    ForEach(unavailable, id: \.title) { row in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(row.title).font(.callout)
                            Text(row.reason).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            if let history {
                LabeledContent {
                    Text(plural(history.runs, "saved run"))
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Earlier T3 work")
                        Text("Runs started before Tot ran projects itself stay readable. Kept for history; it never takes new work.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        } header: { Text("Import from T3 Code") } footer: {
            Text("Copies registered project folders into Tot. Threads and runs stay in T3 Code, and Tot never sends it new work.")
        }
        .listRowBackground(theme.card)
    }

    private func load() async {
        guard let api = store.api else { return }
        do {
            if view == nil { view = await api.cachedSetting("/api/projects") }
            let next: ProjectsPayload = try await api.setting("/api/projects")
            guard !Task.isCancelled, store.api === api else { return }
            view = next; loadError = nil
            if canWrite, home == nil, !next.projects.isEmpty,
               let listing: FolderListing = try? await api.postResult("/api/projects/browse", ["path": ""]) {
                home = listing.home
            }
            if history == nil, let environments: EnvironmentsPayload = try? await api.get("/api/environments") {
                let rows = environments.environments.filter { $0.historical == true }
                if !rows.isEmpty { history = EarlierWork(runs: rows.reduce(0) { $0 + ($1.workCount ?? 0) }) }
            }
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled, store.api === api else { return }
            if case TotError.http(let status, _) = error, [401, 403].contains(status) { view = nil }
            if view == nil { loadError = error.localizedDescription } else { failure = error.localizedDescription }
        }
    }

    private func run(_ fallback: String, _ action: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await action() } catch { failure = error.localizedDescription.isEmpty ? fallback : error.localizedDescription }
            await load()
        }
    }

    private func clean(_ project: ProjectFolder) async {
        guard let api = store.api else { return }
        working = project.id
        defer { working = nil }
        do {
            let result: StorageCleanup = try await api.postResult("/api/projects/clean-storage", ["projectId": project.id])
            notice = result.summary
        } catch { failure = error.localizedDescription }
    }

    private func inspect(_ project: ProjectFolder) async {
        guard let api = store.api else { return }
        working = project.id
        defer { working = nil }
        do {
            let inspection: ProjectInspection = try await api.postResult("/api/projects/inspect", ["projectId": project.id])
            deleting = inspection
        }
        catch { failure = error.localizedDescription }
    }
}

// MARK: - Add project

private struct AddProjectSheet: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @Environment(\.dismiss) private var dismiss
    let hostReady: Bool
    let add: (String, String) async throws -> Void
    @State private var listing: FolderListing?
    @State private var typed = ""
    @State private var title = ""
    @State private var loading = false
    @State private var adding = false
    @State private var error: String?
    @State private var browsing: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Label {
                        Text("On \(Text(listing?.machine ?? "the Tot host").fontWeight(.medium))")
                    } icon: { Image(systemName: "server.rack") }
                    HStack(spacing: 8) {
                        Button("Up one folder", systemImage: "arrow.up") { if let parent = listing?.parent { browse(parent) } }
                            .labelStyle(.iconOnly).buttonStyle(.borderless)
                            .frame(minWidth: 44, minHeight: 44)
                            .disabled(listing?.parent == nil || loading)
                        TextField("Folder path", text: $typed)
                            .font(.callout.monospaced()).secretEntry()
                            .submitLabel(.go)
                            .onSubmit { browse(resolve(typed.trimmingCharacters(in: .whitespaces))) }
                    }
                } footer: { Text("Choose a folder on the computer where Tot runs. The code stays where it is.") }
                .listRowBackground(theme.card)

                Section {
                    if loading && listing == nil {
                        HStack { Spacer(); ProgressView(); Spacer() }
                    } else if let folders = listing?.folders, !folders.isEmpty {
                        ForEach(folders, id: \.path) { folder in
                            Button { browse(folder.path) } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: folder.repository ? "folder.fill.badge.gearshape" : "folder")
                                        .foregroundStyle(folder.repository ? Color.primary : .secondary)
                                    Text(folder.name).foregroundStyle(theme.foreground).lineLimit(1)
                                    Spacer()
                                    if folder.repository { Text("Git").font(.caption2.weight(.medium)).foregroundStyle(Color.primary) }
                                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                                }
                                .contentShape(.rect)
                            }
                            .disabled(loading)
                            .accessibilityLabel(folder.repository ? "\(folder.name), Git repository" : folder.name)
                        }
                    } else {
                        Text("No folders here.").foregroundStyle(.secondary)
                    }
                } header: {
                    HStack {
                        Text("Folders")
                        if loading && listing != nil { ProgressView().controlSize(.mini) }
                    }
                }
                .listRowBackground(theme.card)

                Section("Name") {
                    TextField("Project name", text: $title)
                }
                .listRowBackground(theme.card)

                if let error {
                    Section { Text(error).foregroundStyle(theme.destructive).font(.callout) }
                        .listRowBackground(theme.card)
                }
            }
            .phoneListSurface()
            .navigationTitle("Add a project").inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(adding) }
                ToolbarItem(placement: .confirmationAction) {
                    if adding { ProgressView() } else {
                        Button("Add") { Task { await submit() } }.disabled(!hostReady || listing == nil || loading)
                    }
                }
            }
        }
        .interactiveDismissDisabled(adding)
        .task { if listing == nil { browse("") } }
        .onDisappear { browsing?.cancel() }
    }

    private func resolve(_ value: String) -> String {
        guard let listing, value.hasPrefix("~") else { return value }
        return listing.home + value.dropFirst()
    }

    private func browse(_ path: String) {
        browsing?.cancel()
        browsing = Task {
            guard let api = store.api else { return }
            loading = true; error = nil
            do {
                let next: FolderListing = try await api.postResult("/api/projects/browse", ["path": path])
                try Task.checkCancellation()
                listing = next
                typed = shortPath(next.path, home: next.home)
                title = basename(next.path)
            } catch is CancellationError { return }
            catch let failure as URLError where failure.code == .cancelled { return }
            catch { self.error = error.localizedDescription }
            loading = false
        }
    }

    private func submit() async {
        guard hostReady, let listing else { return }
        adding = true; error = nil
        defer { adding = false }
        do {
            let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
            try await add(listing.path, name.isEmpty ? basename(listing.path) : name)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

// MARK: - Connect T3 Code

private struct ConnectT3Sheet: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.dismiss) private var dismiss
    let initial: String
    let connect: (String) async throws -> Void
    let refresh: () async -> Void
    @State private var endpoint = ""
    @State private var busy = false
    @State private var opened = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("http://127.0.0.1:3773/mcp", text: $endpoint).addressEntry()
                } header: { Text("T3 Code address on the host") } footer: {
                    Text("Keep T3 Code open on the host and approve read-only access. For approval from this iPhone, use T3 Code’s private HTTPS address.")
                }
                .listRowBackground(theme.card)
                Section {
                    Button {
                        Task {
                            busy = true; error = nil
                            defer { busy = false }
                            do { try await connect(endpoint.trimmingCharacters(in: .whitespaces)); opened = true }
                            catch { self.error = error.localizedDescription }
                        }
                    } label: {
                        HStack { Text(opened ? "Open approval again" : "Connect and import"); Spacer(); if busy { ProgressView() } }
                    }
                    .disabled(busy || endpoint.trimmingCharacters(in: .whitespaces).isEmpty)
                    if opened {
                        Button("I approved it — refresh projects") { Task { await refresh(); dismiss() } }
                    }
                } footer: {
                    if let error { Text(error).foregroundStyle(theme.destructive) }
                    else if opened { Text("Approve access in the page that opened, then return here.") }
                }
                .listRowBackground(theme.card)
            }
            .phoneListSurface()
            .navigationTitle("Connect T3 Code").inlineNavigationTitle()
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(opened ? "Done" : "Cancel") { dismiss() } } }
        }
        .onAppear { if endpoint.isEmpty { endpoint = initial } }
    }
}

// MARK: - Delete project

private struct DeleteProjectSheet: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.dismiss) private var dismiss
    let inspection: ProjectInspection
    let remove: (String) async throws -> Void
    @State private var typed = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        let threads = inspection.threads + inspection.archivedThreads
        NavigationStack {
            Form {
                Section {
                    Text("Deletes \(Text(inspection.title).fontWeight(.semibold)) from Tot with \(threads > 0 ? "all \(plural(threads, "thread"))" : "no threads")\(inspection.archivedThreads > 0 ? " (\(inspection.archivedThreads) archived)" : ""). This cannot be undone. The folder and its files stay on disk.")
                    Text(inspection.workspaceRoot).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                .listRowBackground(theme.card)
                if inspection.activeWork > 0 {
                    Section {
                        Label("\(plural(inspection.activeWork, "task")) still running. Stop the work before deleting.",
                              systemImage: "exclamationmark.triangle").foregroundStyle(theme.waiting)
                    }
                    .listRowBackground(theme.card)
                } else {
                    Section {
                        TextField(inspection.title, text: $typed).secretEntry().disabled(busy)
                            .onSubmit { if typed == inspection.title { submit() } }
                    } header: { Text("Type \(inspection.title) to confirm").textCase(nil) }
                    .listRowBackground(theme.card)
                }
                Section {
                    Button(role: .destructive) { submit() } label: {
                        HStack { Text("Delete project"); Spacer(); if busy { ProgressView() } }
                    }
                    .disabled(busy || inspection.activeWork > 0 || typed != inspection.title)
                } footer: { if let error { Text(error).foregroundStyle(theme.destructive) } }
                .listRowBackground(theme.card)
            }
            .phoneListSurface()
            .navigationTitle("Delete project").inlineNavigationTitle()
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) } }
        }
        .interactiveDismissDisabled(busy)
    }

    private func submit() {
        guard !busy else { return }
        Task {
            busy = true; error = nil
            defer { busy = false }
            do { try await remove(typed); dismiss() } catch { self.error = error.localizedDescription }
        }
    }
}

// MARK: - Host contracts

private struct ProjectsPayload: Decodable, Sendable {
    let ready: Bool
    let error: String?
    let projects: [ProjectFolder]
    let importResult: ImportResult?
    let importSource: ImportSource?

    enum CodingKeys: String, CodingKey { case ready, error, projects, importResult, importSource }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ready = (try? c.decode(Bool.self, forKey: .ready)) ?? false
        error = try? c.decodeIfPresent(String.self, forKey: .error)
        projects = (try? c.decode([Lossy<ProjectFolder>].self, forKey: .projects))?.compactMap(\.value) ?? []
        importResult = try? c.decodeIfPresent(ImportResult.self, forKey: .importResult)
        importSource = try? c.decodeIfPresent(ImportSource.self, forKey: .importSource)
    }
}

private struct Unavailable: Decodable, Sendable { let title: String; let reason: String }
private struct ImportResult: Decodable, Sendable { let imported: [String]; let unavailable: [Unavailable] }
private struct ImportSource: Decodable, Sendable {
    struct Last: Decodable, Sendable { let at: Double?; let endpoint: String?; let imported: Int; let unavailable: [Unavailable] }
    let connected: Bool
    let endpoint: String?
    let projectCount: Int?
    let state: String?
    let lastImport: Last?
}

/// Mirrors desktop `importStatus`: what the T3 Code row says and offers.
private struct ProjectImportState {
    static let defaultEndpoint = "http://127.0.0.1:3773/mcp"
    let state: String
    let endpoint: String?
    let last: ImportSource.Last?

    init(source: ImportSource?, result: ImportResult?) {
        last = source?.lastImport ?? result.map { .init(at: nil, endpoint: nil, imported: $0.imported.count, unavailable: $0.unavailable) }
        state = source?.state ?? (source?.connected == true ? "connected"
            : source?.endpoint != nil ? "expired"
            : (last != nil || (source?.projectCount ?? 0) > 0) ? "disconnected" : "never")
        endpoint = source?.endpoint ?? last?.endpoint
    }

    var badge: String {
        switch state {
        case "connected": "Connected"
        case "expired": "Approval expired"
        case "pending": "Waiting for approval"
        case "disconnected": "Not connected"
        default: "Not linked"
        }
    }
    var warn: Bool { state == "expired" || state == "pending" }
    var canImport: Bool { state == "connected" }
    var canDisconnect: Bool { ["connected", "expired", "pending"].contains(state) }
    var connectLabel: String { state == "never" ? "Connect" : "Reconnect" }
    var summary: String {
        var parts: [String] = []
        if let endpoint, let host = URL(string: endpoint)?.host() { parts.append(host) }
        if let last {
            if let at = last.at {
                let date = Date(timeIntervalSince1970: at / 1000)
                parts.append("Last import \(date.formatted(.relative(presentation: .named)))")
            } else { parts.append("Imported before") }
            parts.append(plural(last.imported, "folder"))
            if !last.unavailable.isEmpty { parts.append("\(last.unavailable.count) unavailable") }
        } else { parts.append("Never imported") }
        return parts.joined(separator: " · ")
    }
}

private struct FolderListing: Decodable, Sendable {
    struct Folder: Decodable, Sendable { let name: String; let path: String; let repository: Bool }
    let path: String
    let parent: String?
    let home: String
    let repository: Bool
    let machine: String
    let folders: [Folder]
}

private struct ConnectResult: Decodable, Sendable { let url: String }

private struct ProjectInspection: Decodable, Identifiable, Sendable {
    let projectId: String
    let title: String
    let workspaceRoot: String
    let threads: Int
    let archivedThreads: Int
    let activeWork: Int
    var id: String { projectId }
}

private struct StorageCleanup: Decodable, Sendable {
    let removed: Int
    let kept: Int
    let failed: Int
    let bytesFreed: Int64

    var summary: String {
        if removed == 0 && failed == 0 {
            return kept > 0 ? "Nothing to clean. \(plural(kept, "worktree")) kept by your retention rules." : "Nothing to clean."
        }
        var parts: [String] = []
        if removed > 0 {
            let freed = bytesFreed > 0 ? ", freed \(bytesFreed.formatted(.byteCount(style: .file)))" : ""
            parts.append("Removed \(plural(removed, "worktree"))\(freed).")
        }
        if kept > 0 { parts.append("\(kept) kept.") }
        if failed > 0 { parts.append("\(failed) could not be removed.") }
        return parts.joined(separator: " ")
    }
}

private struct EnvironmentsPayload: Decodable, Sendable {
    struct Environment: Decodable, Sendable { let historical: Bool?; let workCount: Int? }
    let environments: [Environment]
}

private struct EarlierWork { let runs: Int }

private func plural(_ count: Int, _ word: String) -> String { "\(count) \(word)\(count == 1 ? "" : "s")" }
private func basename(_ path: String) -> String {
    var trimmed = Substring(path)
    while trimmed.count > 1, trimmed.hasSuffix("/") { trimmed = trimmed.dropLast() }
    return trimmed.split(separator: "/").last.map(String.init) ?? String(trimmed)
}
/// `~/github/tot` reads better than the full home path.
private func shortPath(_ path: String, home: String?) -> String {
    guard let home, !home.isEmpty else { return path }
    if path == home { return "~" }
    return path.hasPrefix(home + "/") ? "~" + path.dropFirst(home.count) : path
}
