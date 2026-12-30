import SwiftUI

/// Desktop Settings › Apps & connections: each provider's own apps, plugins, MCP servers and skills,
/// and Tot's direct service connections. Full-control devices can manage provider apps on the host.
struct NativeApps: View {
    var instanceID: String? = nil
    @State private var shared = false

    var body: some View {
        List {
            Section {
                Picker("Connection type", selection: $shared) {
                    Text("Provider apps").tag(false)
                    Text("Direct connections").tag(true)
                }.pickerStyle(.segmented).listRowBackground(Color.clear).listRowInsets(EdgeInsets())
            } footer: {
                Text("Experimental: apps and connections may be unstable.")
            }
            if !shared { FleetSettingsLink(title: "Manage apps and plugins", page: .apps) }
            if shared { DirectConnections() } else { ProviderApps(initial: instanceID) }
        }
        .phoneListSurface()
        .navigationTitle("Apps & connections").inlineNavigationTitle()
    }
}

// MARK: - Provider apps

private struct ProviderApps: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    let initial: String?
    @State private var providers: [AppsProvider]?
    @State private var providersError: String?
    @State private var selection: String?
    @State private var installed: [String: PluginManagerView] = [:]
    @State private var catalog: [String: PluginManagerView] = [:]
    @State private var errors: [String: String] = [:]
    @State private var loading = false
    @State private var browsing = false
    @State private var query = ""

    private var selected: AppsProvider? {
        providers?.first { $0.instanceId == selection } ?? providers?.first
    }

    var body: some View {
        Section {
            if let providers, !providers.isEmpty {
                Picker(selection: Binding(get: { selected?.instanceId ?? "" }, set: { selection = $0 })) {
                    ForEach(providers) { provider in
                        Label { Text(provider.name) } icon: { ProviderMark(driver: provider.driver, size: 20) }.tag(provider.instanceId)
                    }
                } label: {
                    Label { Text("Provider") } icon: { ProviderMark(driver: selected?.driver, size: 20) }
                }.pickerStyle(.navigationLink)
            } else if let providersError {
                Text(providersError).foregroundStyle(theme.destructive)
            } else if providers != nil {
                Text("No provider is ready. Install and enable one in Providers to manage its apps.").foregroundStyle(.secondary)
            } else {
                SettingsLoading(label: "Loading providers")
            }
            if let selected, !selected.installed || !selected.enabled {
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(selected.name) is \(selected.installed ? "disabled" : "not installed")").font(.tot(.headline))
                    Text("Set up this provider in Providers to manage its supported apps and plugins.").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }.listRowBackground(theme.card)
        .task { await loadProviders() }
        .task(id: "\(selected?.instanceId ?? "")|\(browsing)") { if let id = selected?.instanceId { await load(id, refresh: false) } }

        if let id = selected?.instanceId {
            Section {
                Picker("View", selection: $browsing) {
                    Text("Installed").tag(false)
                    Text("Browse").tag(true)
                }.pickerStyle(.segmented)
                TextField("Search apps", text: $query).textInputAutocapitalization(.never).autocorrectionDisabled()
                Button {
                    Task { await load(id, refresh: true) }
                } label: {
                    HStack { Label(loading ? "Refreshing…" : "Refresh", systemImage: "arrow.clockwise"); if loading { Spacer(); ProgressView() } }
                }.disabled(loading)
            } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    if let notice = (installed[id] ?? catalog[id])?.notice, !notice.isEmpty { Text(notice) }
                    Text("Each provider keeps its own sign-in, trust and tool permissions.")
                }
            }.listRowBackground(theme.card)
            if let error = errors[id] {
                Section { Text(error).foregroundStyle(theme.destructive) }.listRowBackground(theme.card)
            }
            if let warnings = (installed[id] ?? catalog[id])?.warnings, !warnings.isEmpty {
                Section { ForEach(warnings, id: \.self) { Text($0).font(.footnote).foregroundStyle(theme.waiting) } }.listRowBackground(theme.card)
            }
            listing(id)
            if let capabilities = installed[id]?.capabilities, !capabilities.isEmpty {
                Section("What \(selected?.name ?? "this provider") supports") {
                    ForEach(capabilities, id: \.kind) { capability in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack {
                                Text(kindTitles[capability.kind] ?? capability.kind)
                                Spacer()
                                Text(supportLabels[capability.support] ?? capability.support).font(.caption).foregroundStyle(.secondary)
                            }
                            if !capability.detail.isEmpty { Text(capability.detail).font(.caption).foregroundStyle(.secondary) }
                        }
                    }
                }.listRowBackground(theme.card)
            }
        }
    }

    @ViewBuilder private func listing(_ id: String) -> some View {
        let source = browsing ? (catalog[id] ?? installed[id]) : installed[id]
        if let source {
            let apps = source.entries
                .filter { browsing || $0.state != "available" }
                .filter { !$0.unnamed }
                .filter { query.isEmpty || ($0.title + " " + ($0.description ?? "") + " " + ($0.developer ?? "")).localizedStandardContains(query) }
            let groups: [EntryGroup] = browsing
                ? Dictionary(grouping: apps, by: { $0.category ?? (($0.kind == "skill") ? "Skills" : "Other") })
                    .sorted { $0.key == "Other" ? false : $1.key == "Other" ? true : $0.key < $1.key }
                    .map { group in EntryGroup(title: group.key, rows: group.value.sorted(by: featuredFirst)) }
                : kindOrder.compactMap { kind in
                    let rows = apps.filter { $0.kind == kind }.sorted { $0.title < $1.title }
                    return rows.isEmpty ? nil : EntryGroup(title: kindTitles[kind] ?? kind, rows: rows)
                }
            ForEach(groups, id: \.title) { group in
                Section("\(group.title) · \(group.rows.count)") {
                    ForEach(group.rows, id: \.rowKey) { entry in
                        NavigationLink {
                            Form {
                                Section {
                                    AppRow(entry: entry, provider: selected?.name ?? "Provider")
                                    if let description = entry.description { Text(description) }
                                }.listRowBackground(theme.card)
                                Section("Details") {
                                    if let developer = entry.developer { LabeledContent("Developer", value: developer) }
                                    if let provider = selected?.name { LabeledContent("Provider", value: provider) }
                                    if let category = entry.category { LabeledContent("Category", value: category) }
                                    LabeledContent("Scope", value: entry.scope.capitalized)
                                    if entry.setupRequired == true { Text("Setup required in the provider.") }
                                }.listRowBackground(theme.card)
                            }.phoneListSurface().navigationTitle(entry.title).inlineNavigationTitle()
                        } label: {
                            AppRow(entry: entry, provider: selected?.name ?? "Provider")
                        }
                    }
                }.listRowBackground(theme.card)
            }
            if groups.isEmpty {
                Section {
                    Text(query.isEmpty ? (browsing ? "This provider reported no apps to browse." : "Nothing installed yet.") : "No matching apps")
                        .foregroundStyle(.secondary)
                }.listRowBackground(theme.card)
            }
        } else if errors[id] == nil {
            Section { SettingsLoading(label: "Loading apps") }.listRowBackground(theme.card)
        }
    }

    private func loadProviders() async {
        guard let api = store.api else { return }
        do {
            if providers == nil, let saved: AppsProviderView = await api.cachedSetting("/api/providers"), saved.available {
                providers = saved.providers ?? []
                if selection == nil { selection = initial }
            }
            let view: AppsProviderView = try await api.setting("/api/providers")
            if view.available == false { providersError = view.reason ?? "This host cannot manage providers."; providers = []; return }
            providers = view.providers ?? []
            providersError = nil
            if selection == nil { selection = initial.flatMap { id in providers?.first { $0.instanceId == id }?.instanceId } }
        } catch TotError.http(404, _) {
            providersError = "This host is older than provider management. Update its Tot to manage apps here."
        } catch { providersError = error.localizedDescription }
    }

    private func load(_ id: String, refresh: Bool) async {
        guard let api = store.api else { return }
        loading = refresh; defer { loading = false }
        errors[id] = nil
        var address = URLComponents()
        address.path = "/api/provider-plugins"
        func path(_ discover: Bool, forced: Bool = false) -> String? {
            address.queryItems = [URLQueryItem(name: "instanceId", value: id)]
                + (discover ? [URLQueryItem(name: "discover", value: "1")] : [])
                + (forced ? [URLQueryItem(name: "refresh", value: "1")] : [])
            return address.string
        }
        do {
            if refresh || installed[id] == nil, let key = path(false), let path = path(false, forced: refresh) {
                if installed[id] == nil { installed[id] = await api.cachedSetting(key) }
                installed[id] = try await api.setting(path, cacheAs: key)
            }
            if browsing, refresh || catalog[id] == nil, let key = path(true), let path = path(true, forced: refresh) {
                if catalog[id] == nil { catalog[id] = await api.cachedSetting(key) }
                catalog[id] = try await api.setting(path, cacheAs: key)
            }
        } catch is CancellationError {
        } catch let error as URLError where error.code == .cancelled {
        } catch let error as URLError where error.code == .timedOut {
            errors[id] = "The provider's list timed out. Refresh to retry, or complete setup in the provider. Installed packages do not confirm access."
        } catch { errors[id] = error.localizedDescription }
    }
}

private struct AppRow: View {
    @Environment(\.conversationTheme) private var theme
    let entry: ProviderExtension
    let provider: String
    var body: some View {
        HStack(spacing: 12) {
            AppTile(icon: entry.icon, name: entry.title)
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.title).lineLimit(1)
                let detail = [entry.developer, entry.description].compactMap { $0 }.joined(separator: " • ")
                if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
            }
            Spacer(minLength: 8)
            status
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var status: some View {
        let (label, tone): (String, Color) = switch (entry.kind, entry.state) {
        case (_, "available"): (entry.actions.contains("install") ? "Not added" : "Set up in provider", .secondary)
        case ("app", "disabled"): ("Disabled", .secondary)
        case ("app", _): (entry.runtimeCallable == true ? "Enabled" : "Unavailable", .secondary)
        case ("skill", _): ("Available", .secondary)
        case (_, "disabled"): ("Disabled", .secondary)
        case (_, "error"): ("Needs attention", theme.destructive)
        case _ where entry.setupRequired == true: ("Setup required", .secondary)
        case (_, "configured"): ("Configured", .secondary)
        default: ("Installed", theme.settled)
        }
        if label == "Installed" {
            Image(systemName: "checkmark").foregroundStyle(tone).accessibilityLabel("Installed")
        } else {
            Text(label).font(.caption).foregroundStyle(tone).multilineTextAlignment(.trailing)
        }
    }
}

/// A provider-supplied logo when it is an HTTPS image or an inlined raster, otherwise a monogram.
private struct AppTile: View {
    @Environment(\.conversationTheme) private var theme
    let icon: String?
    let name: String
    var body: some View {
        Group {
            if let icon, icon.hasPrefix("https:"), let url = URL(string: icon) {
                AsyncImage(url: url) { image in image.resizable().scaledToFit() } placeholder: { monogram }
            } else if let icon, icon.hasPrefix("data:image/"), !icon.hasPrefix("data:image/svg"),
                      let comma = icon.firstIndex(of: ","), let data = Data(base64Encoded: String(icon[icon.index(after: comma)...])),
                      let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFit().padding(6)
            } else { monogram }
        }
        .frame(width: 36, height: 36)
        .background(theme.muted, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        .accessibilityHidden(true)
    }
    private var monogram: some View {
        Text(name.first.map { String($0).uppercased() } ?? "?").font(.headline).foregroundStyle(.secondary)
    }
}

// MARK: - Direct connections

private struct DirectConnections: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @State private var view: AppConnectionsView?
    @State private var error: String?
    @State private var busy = false
    @State private var name = ""
    @State private var address = ""
    @State private var removing: AppConnection?

    var body: some View {
        Group {
            if store.connection?.fullControl != true {
                Section {
                    Text("Apps & connections requires full control access on this Tot device. Pair again with full control to connect services.")
                        .foregroundStyle(.secondary)
                }.listRowBackground(theme.card)
            } else {
                content
            }
        }
        .task { await reload() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await reload() } } }
        .confirmationDialog("Remove \(removing?.name ?? "this connection")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { connection in
            Button("Remove", role: .destructive) { act { try await $0.post("/api/app-connections/disconnect", ["id": connection.id]) } }
        } message: { _ in Text("Tot disconnects this service and forgets which conversations can use it.") }
    }

    @ViewBuilder private var content: some View {
        Section {
            Text("Connect a service to Tot itself and choose which conversations can use it. Your provider’s existing apps stay under Provider apps.")
                .font(.footnote).foregroundStyle(.secondary)
            Button { Task { await reload() } } label: {
                HStack { Label("Refresh connections", systemImage: "arrow.clockwise"); if busy && view == nil { Spacer(); ProgressView() } }
            }.disabled(busy)
            if let error { Text(error).foregroundStyle(theme.destructive) }
            if let sessionError = view?.sessionError { Text(sessionError).font(.footnote).foregroundStyle(theme.waiting) }
        }.listRowBackground(theme.card)
        if let view {
            ForEach(view.connections) { connection in connectionSection(connection, sessions: view.sessions) }
            let presets = view.presets.filter { preset in preset.ownApp != true && !view.connections.contains { $0.presetId == preset.id } }
            if !presets.isEmpty {
                Section("Add a service") {
                    ForEach(presets) { preset in
                        Button {
                            act { try await $0.post("/api/app-connections/create", ["presetId": preset.id]) }
                        } label: {
                            HStack(spacing: 12) {
                                AppTile(icon: nil, name: preset.name)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(preset.name).foregroundStyle(theme.foreground)
                                    Text(preset.description).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Image(systemName: "plus.circle").accessibilityHidden(true)
                            }
                        }.disabled(busy).accessibilityLabel("Add \(preset.name)")
                    }
                }.listRowBackground(theme.card)
            }
            Section {
                TextField("Service name", text: $name)
                TextField("https://service.example/mcp", text: $address)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                Button("Add service") {
                    let body = ["name": name, "url": address]
                    act { try await $0.post("/api/app-connections/create", body); name = ""; address = "" }
                }.disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty || name.count > 80
                           || URL(string: address)?.scheme != "https")
            } header: { Text("Connect a custom service") } footer: { Text("Use the service’s MCP HTTPS address.") }
                .listRowBackground(theme.card)
        } else if error == nil {
            Section { HStack { Text("Loading connections…").foregroundStyle(.secondary); Spacer(); ProgressView() } }.listRowBackground(theme.card)
        }
    }

    @ViewBuilder private func connectionSection(_ connection: AppConnection, sessions: [AppSession]) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(connection.name).font(.tot(.headline))
                    Spacer()
                    Text(statusLabels[connection.status] ?? connection.status).font(.caption)
                        .foregroundStyle(connection.status == "connected" ? theme.settled
                                         : connection.status == "unavailable" ? theme.destructive
                                         : connection.status == "needs-sign-in" ? theme.waiting : .secondary)
                }
                if !connection.detail.isEmpty { Text(connection.detail).font(.footnote).foregroundStyle(.secondary) }
                if connection.toolCount > 0 { Text("\(connection.toolCount) \(connection.toolCount == 1 ? "tool" : "tools")").font(.caption).foregroundStyle(.secondary) }
            }
            Button(connection.status == "disconnected" ? "Connect" : "Reconnect") {
                act { api in
                    let result: ConnectResult = try await api.postResult("/api/app-connections/connect", ["id": connection.id])
                    if let link = result.authorizationUrl, let url = URL(string: link), url.scheme == "https", url.user == nil, url.password == nil {
                        openURL(url)
                    }
                }
            }.disabled(busy || connection.configurationEnabled == false || connection.local == true)
            if connection.local == true {
                Text("Connect local commands on the host desktop.").font(.caption).foregroundStyle(.secondary)
            }
            Button("Remove", role: .destructive) { removing = connection }.disabled(busy)
            ForEach(sessions.filter { connection.allows($0) || connection.grants.contains($0.key) }) { session in
                let granted = connection.grants.contains(session.key)
                PhoneToggle(isOn: Binding(get: { granted }, set: { allowed in
                    act { try await $0.post("/api/app-connections/grant", ["id": connection.id, "environmentId": session.environmentId,
                                                                          "threadId": session.threadId, "providerInstanceId": session.providerInstanceId,
                                                                          "allowed": allowed]) }
                })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(session.title)
                        if !connection.allows(session) {
                            Text("Disabled for this project. You can revoke the saved grant.").font(.caption).foregroundStyle(.secondary)
                        } else if !session.reason.isEmpty {
                            Text(session.reason).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }.disabled(busy || (!granted && (!session.supported || connection.status != "connected")))
            }
        } footer: {
            Text("Choose conversations above. Reconnecting clears these choices; new tools may need a new provider session.")
        }.listRowBackground(theme.card)
    }

    private func act(_ operation: @escaping @MainActor (BackendClient) async throws -> Void) {
        guard let api = store.api, !busy else { return }
        busy = true; error = nil
        Task {
            defer { busy = false }
            do {
                try await operation(api)
                view = try await api.setting("/api/app-connections")
            } catch { self.error = "The connection action failed. Refresh and check its status before retrying. (\(error.localizedDescription))" }
        }
    }

    private func reload() async {
        guard store.connection?.fullControl == true, let api = store.api else { return }
        busy = true; defer { busy = false }
        do {
            if view == nil { view = await api.cachedSetting("/api/app-connections") }
            view = try await api.setting("/api/app-connections"); error = nil
        }
        catch is CancellationError {}
        catch let error as URLError where error.code == .cancelled {}
        catch { self.error = "Connections could not be loaded. Check this device's access and retry. (\(error.localizedDescription))" }
    }
}

// MARK: - Host contract (src/shared/provider-plugins.ts, src/shared/app-connections.ts)

private struct AppsProviderView: Decodable, Sendable {
    let available: Bool
    let reason: String?
    let providers: [AppsProvider]?
}

private struct AppsProvider: Decodable, Identifiable, Sendable {
    let instanceId: String
    let driver: String
    let name: String
    let enabled: Bool
    let installed: Bool
    var id: String { instanceId }
}

private struct PluginManagerView: Decodable, Sendable {
    struct Capability: Decodable, Sendable { let kind: String; let support: String; let detail: String }
    let capabilities: [Capability]
    let entries: [ProviderExtension]
    let notice: String
    let warnings: [String]?
}

private struct EntryGroup { let title: String; let rows: [ProviderExtension] }

private struct ProviderExtension: Decodable, Sendable {
    let id: String
    let name: String?
    let description: String?
    let icon: String?
    let category: String?
    let developer: String?
    let featured: Bool?
    let setupRequired: Bool?
    let runtimeCallable: Bool?
    let kind: String
    let scope: String
    let state: String
    let actions: [String]
    var rowKey: String { "\(kind)|\(scope)|\(id)" }

    /// Some catalogs list apps only by an opaque id; desktop leaves those out.
    var unnamed: Bool { (name ?? id).range(of: #"^(.*[:/])?app-[0-9a-f]{16,}$"#, options: [.regularExpression, .caseInsensitive]) != nil }
    var title: String {
        if let name, !name.isEmpty { return name }
        let slug = id.split(whereSeparator: { "/:@".contains($0) }).last.map(String.init) ?? id
        return slug.split(whereSeparator: { "-_".contains($0) }).map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }
}

private struct AppConnectionsView: Decodable, Sendable {
    let connections: [AppConnection]
    let presets: [AppPreset]
    let sessions: [AppSession]
    let sessionError: String?
}

private struct AppConnection: Decodable, Identifiable, Sendable {
    let id: String
    let presetId: String?
    let name: String
    let status: String
    let detail: String
    let toolCount: Int
    let grants: [String]
    let allowedThreadIds: [String]?
    let configurationEnabled: Bool?
    let local: Bool?

    func allows(_ session: AppSession) -> Bool {
        allowedThreadIds?.contains(session.threadId) ?? true
    }
}

private struct AppPreset: Decodable, Identifiable, Sendable {
    let id: String
    let name: String
    let description: String
    let ownApp: Bool?
}

private struct AppSession: Decodable, Identifiable, Sendable {
    let environmentId: String
    let threadId: String
    let providerInstanceId: String
    let title: String
    let supported: Bool
    let reason: String
    var id: String { key }
    /// Matches desktop's sessionKey: JSON.stringify([environmentId, threadId, providerInstanceId]).
    var key: String {
        let data = try? JSONSerialization.data(withJSONObject: [environmentId, threadId, providerInstanceId], options: [.withoutEscapingSlashes])
        return data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
    }
}

private struct ConnectResult: Decodable, Sendable { let authorizationUrl: String? }

private func featuredFirst(_ a: ProviderExtension, _ b: ProviderExtension) -> Bool {
    let rank = (a.featured == true ? 0 : 1, b.featured == true ? 0 : 1)
    return rank.0 != rank.1 ? rank.0 < rank.1 : a.title < b.title
}

private let kindOrder = ["app", "plugin", "mcp", "skill"]
private let kindTitles = ["app": "Connected apps", "plugin": "Plugins", "mcp": "MCP servers", "skill": "Skills"]
private let supportLabels = ["manage": "Manageable", "read-only": "View only", "manual": "Set up in provider", "unsupported": "Not supported"]
private let statusLabels = ["disconnected": "Not connected", "checking": "Checking", "needs-sign-in": "Sign in needed",
                            "connected": "Connected", "unavailable": "Unavailable"]
