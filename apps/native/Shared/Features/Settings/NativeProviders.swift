import SwiftUI

/// The host's provider instances, matching desktop Settings › Providers. A paired phone can enable,
/// rename and update providers. Full-control devices also have the shared host editor.
struct NativeProviders: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @State private var model = ProviderMaintenanceModel()
    @State private var voiceModel = NativeVoiceModel()

    var body: some View {
        List {
            Section("Model") {
                NavigationLink { ComposerSettingsView(showsDone: false) } label: {
                    HStack(spacing: 12) {
                        ProviderMark(driver: store.selectedDriver, size: 24)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Lead model")
                            Text(store.modelLabel).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                NavigationLink { ComposerSettingsView(showsDone: false, worker: true) } label: {
                    let worker = store.state?.preferences.workerModel
                    let provider = store.composerProviders.first { $0.id == worker?.providerId }
                    let model = provider?.models.first { $0.id == worker?.modelId }
                    LabeledContent("Worker model", value: model?.label ?? worker?.modelId ?? "Follow Tot")
                }
                if let reason = store.modelSettingsBlocker { Text(reason).font(.footnote).foregroundStyle(.secondary) }
            }.listRowBackground(theme.card)
            if let error = model.error {
                Section { Text(error).foregroundStyle(theme.destructive) }.listRowBackground(theme.card)
            }
            NativeVoiceModelSettings(model: voiceModel)
            switch model.phase {
            case .loading:
                Section { SettingsLoading(label: "Loading providers") }.listRowBackground(theme.card)
            case .unsupported:
                unavailable("Update this Tot host", "This host is older than provider management. Update its Tot to manage providers here.")
            case .unavailable(let reason):
                unavailable("Providers unavailable", reason)
            case .failed(let message):
                unavailable("Providers unavailable", message, retry: true)
            case .ready(let view):
                ready(view)
            }
        }
        .phoneListSurface()
        .navigationTitle("Providers").inlineNavigationTitle()
        .task { if let api = store.api { await model.load(api) } }
        .task { if let api = store.api { await voiceModel.load(api) } }
        .task(id: model.polling) {
            while model.polling, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1.5))
                if let api = store.api { await model.load(api) }
            }
        }
        .refreshable {
            if let api = store.api {
                await voiceModel.load(api)
                await model.load(api)
            }
        }
        .environment(model)
    }

    @ViewBuilder private func unavailable(_ title: String, _ detail: String, retry: Bool = false) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.tot(.headline))
                Text(detail).font(.footnote).foregroundStyle(.secondary)
            }
            if retry { Button("Retry") { Task { if let api = store.api { await model.load(api) } } } }
        }.listRowBackground(theme.card)
    }

    @ViewBuilder private func ready(_ view: ProviderMaintenanceView) -> some View {
        let enabled = view.providers.filter(\.enabled)
        let ordered = enabled.filter(\.installed) + enabled.filter { !$0.installed }
        let disabled = view.providers.filter { !$0.enabled }
        Section {
            ForEach(ordered) { row in
                NavigationLink { NativeProviderDetail(instanceID: row.instanceId).environment(model) } label: { ProviderSummary(row: row) }
            }
            if ordered.isEmpty { Text("No provider is enabled. Turn one on below so Tot can work.").font(.footnote).foregroundStyle(.secondary) }
        } header: { Text("Enabled · \(ordered.count)") } footer: {
            VStack(alignment: .leading, spacing: 4) {
                Text("The AI tools Tot can use on \(view.host?.name ?? "this host"). Each signs in through its own CLI.")
                if let refreshError = view.refreshError { Text(refreshError).foregroundStyle(theme.waiting) }
            }
        }.listRowBackground(theme.card)
        if !disabled.isEmpty {
            Section("Disabled · \(disabled.count)") {
                ForEach(disabled) { row in
                    HStack(spacing: 12) {
                        ProviderMark(driver: row.driver, size: 24).grayscale(1).opacity(0.7)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(row.name).foregroundStyle(.secondary)
                            Text([row.version.map(versionLabel), row.installed ? nil : "Not installed"].compactMap { $0 }.joined(separator: " · "))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        EnabledToggle(row: row)
                    }
                }
            }.listRowBackground(theme.card)
        }
        Section {
            let eligible = model.updatable(view.providers)
            if eligible.count >= 2 || model.updatingAll {
                let outdatedCount = view.providers.filter(\.outdated).count
                Button { Task { if let api = store.api { await model.updateAll(eligible, api: api) } } } label: {
                    HStack {
                        Label(model.updatingAll ? "Updating…" : eligible.count == outdatedCount ? "Update all" : "Update \(eligible.count)",
                              systemImage: "arrow.down.circle")
                        if model.updatingAll { Spacer(); ProgressView() }
                    }
                }.disabled(model.updatingAll || !model.canWrite(store))
            }
            Button { Task { if let api = store.api { await model.check(api) } } } label: {
                HStack {
                    Label(model.checking ? "Checking…" : "Check for updates", systemImage: "arrow.clockwise")
                    if model.checking { Spacer(); ProgressView() }
                }
            }.disabled(model.checking || !view.updateChecks || !model.canWrite(store))
            PhoneToggle("Check for updates automatically", isOn: Binding(
                get: { view.updateChecks },
                set: { value in Task { if let api = store.api { await model.change("/api/providers/update-checks", ["enabled": value], api: api) } } }
            )).disabled(!model.canWrite(store))
        } header: { Text("Updates") } footer: {
            Text("Looks up newer versions on \(view.host?.name ?? "this host"). Nothing installs until you press Update."
                 + (view.lastCheckedAt.map { " Last checked \(relative($0))." } ?? ""))
        }.listRowBackground(theme.card)
        Section {
            FleetSettingsLink(title: "Manage provider accounts and paths", page: .providers)
        }.listRowBackground(theme.card)
    }
}

private struct NativeVoiceModelSettings: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    let model: NativeVoiceModel

    var body: some View {
        Group {
            if let settings = model.settings {
                Section {
                    Picker("Voice model", selection: Binding(
                        get: { model.settings?.selection },
                        set: { value in Task { if let api = store.api { await model.save(value, api: api) } } }
                    )) {
                        Text("Use host default").tag(nil as String?)
                        ForEach(settings.models) { model in Text(model.label).tag(Optional(model.id)) }
                    }
                    .accessibilityIdentifier("tot.live-voice-model")
                    .disabled(model.busy || store.connection?.scopes.contains("settings:write") != true)
                    if let error = model.error { Text(error).font(.footnote).foregroundStyle(theme.destructive) }
                } header: { Text("Live Voice") } footer: {
                    Text((settings.selection == nil ? "Host default: \(settings.effectiveLabel). " : "")
                         + "Changes apply to new calls on desktop and iPhone. Open or snoozed calls keep their model. The OpenAI API key stays on the host.")
                }.listRowBackground(theme.card)
            } else if let error = model.error {
                Section("Live Voice") {
                    Text(error).font(.footnote).foregroundStyle(theme.destructive)
                    Button("Retry") { Task { if let api = store.api { await model.load(api) } } }
                }.listRowBackground(theme.card)
            }
        }
    }
}

@MainActor @Observable
private final class NativeVoiceModel {
    struct Snapshot: Decodable, Sendable {
        struct Model: Decodable, Sendable, Identifiable { let id: String; let label: String }
        let selection: String?
        let effectiveLabel: String
        let models: [Model]
    }

    private(set) var settings: Snapshot?
    private(set) var error: String?
    private(set) var busy = false

    func load(_ api: BackendClient) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            settings = try await api.get("/api/voice/settings")
            error = nil
        } catch TotError.http(let code, let message)
            where code == 404 || (code == 403 && message == "This device has not been approved for this action.") {
            settings = nil
            error = nil
        } catch is CancellationError {
        } catch let unavailable as URLError where unavailable.code == .cancelled {
        } catch { self.error = error.localizedDescription }
    }

    func save(_ selection: String?, api: BackendClient) async {
        guard !busy, selection != settings?.selection else { return }
        busy = true
        defer { busy = false }
        do {
            settings = try await api.postResult("/api/voice/settings", ["model": selection.map { $0 as Any } ?? NSNull()])
            error = nil
        } catch { self.error = error.localizedDescription }
    }
}

// MARK: - Detail

private struct NativeProviderDetail: View {
    @Environment(TotStore.self) private var store
    @Environment(ProviderMaintenanceModel.self) private var model
    @Environment(\.conversationTheme) private var theme
    let instanceID: String
    @State private var name = ""
    @State private var editedName = false
    @State private var saving = false
    @State private var showOutput = false

    var body: some View {
        Group {
            if let row = model.view?.providers.first(where: { $0.instanceId == instanceID }) {
                content(row)
            } else {
                ContentUnavailableView("Provider unavailable", systemImage: "cpu",
                                       description: Text("This provider is no longer configured on the host."))
            }
        }
        .phoneListSurface()
        .navigationTitle(model.view?.providers.first { $0.instanceId == instanceID }?.name ?? "Provider").inlineNavigationTitle()
    }

    @ViewBuilder private func content(_ row: ProviderRow) -> some View {
        let running = row.updateActive || model.requested.contains(row.instanceId)
        List {
            Section {
                HStack(spacing: 14) {
                    ProviderMark(driver: row.driver, size: 36)
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(row.name).font(.tot(.headline))
                            if row.inUse { Text("In use").font(.caption2.weight(.medium)).padding(.horizontal, 6).padding(.vertical, 1).background(theme.muted, in: Capsule()) }
                        }
                        StatusLine(row: row)
                    }
                    Spacer()
                    EnabledToggle(row: row, disabled: running)
                }
                notes(row, running: running)
                if row.updateCandidate || running {
                    let version = row.targetVersion ?? row.latestVersion
                    Button { Task { if let api = store.api { await model.update(row, api: api) } } } label: {
                        HStack {
                            Label(running ? "Updating" : row.update?.status == "failed" ? "Retry update"
                                  : row.targetVersion.map { "Use \(versionLabel($0))" } ?? "Update to \(version.map(versionLabel) ?? "latest")",
                                  systemImage: "arrow.down.circle")
                            if running { Spacer(); ProgressView() }
                        }
                    }.disabled(running || !model.canUpdate(store))
                }
            }.listRowBackground(theme.card)

            Section("Details") {
                LabeledContent("Instance") { Text(row.instanceId).font(.footnote.monospaced()).textSelection(.enabled) }
                if let version = row.version { LabeledContent("Version", value: versionLabel(version)) }
                if let method = row.installationMethod { LabeledContent("Installed with", value: method) }
                if let checked = row.checkedAt { LabeledContent("Version checked", value: relative(checked)) }
                if let target = row.targetVersion, target != row.version {
                    LabeledContent("Recommended") {
                        Text("\(versionLabel(target)), for compatibility. It may be older than the latest release.").multilineTextAlignment(.trailing)
                    }
                }
                NavigationLink { NativeApps(instanceID: row.instanceId) } label: { Label("Apps & connections", systemImage: "square.grid.2x2") }
                    .disabled(!row.installed)
            }.listRowBackground(theme.card)

            Section {
                TextField("Name", text: Binding(get: { editedName ? name : (row.name == row.instanceId ? "" : row.name) },
                                                set: { name = $0; editedName = true }), prompt: Text(row.driver))
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                Button {
                    saving = true
                    Task {
                        defer { saving = false }
                        if let api = store.api, await model.change("/api/providers/settings", ["instanceId": row.instanceId, "displayName": name], api: api) { editedName = false }
                    }
                } label: { HStack { Text("Save name"); if saving { Spacer(); ProgressView() } } }
                .disabled(saving || !editedName || name == (row.name == row.instanceId ? "" : row.name) || !model.canWrite(store))
                LabeledContent("Binary path", value: nonEmpty(row.config?.binaryPath) ?? row.driver)
                LabeledContent("Home or config directory", value: nonEmpty(row.config?.homePath) ?? "Default")
                LabeledContent("Launch arguments", value: nonEmpty(row.config?.launchArgs) ?? "None")
            } header: { Text("Settings") } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    if row.managedBy != nil { Text("This host runs an older Tot that still syncs this provider from T3 Code. Update the host’s Tot if a change is not saved.") }
                    if row.config == nil { Text("Built in. Saving creates this provider’s settings on the host.") }
                    if let config = row.config, config.customModels > 0 || !config.environment.isEmpty {
                        Text([config.customModels > 0 ? "\(config.customModels) custom \(config.customModels == 1 ? "model" : "models")" : nil,
                              config.environment.isEmpty ? nil : "environment \(config.environment.joined(separator: ", "))"]
                            .compactMap { $0 }.joined(separator: " · ") + " stay unchanged.")
                    }
                }
            }.listRowBackground(theme.card)
        }
    }

    @ViewBuilder private func notes(_ row: ProviderRow, running: Bool) -> some View {
        if row.installed && row.auth != "authenticated" {
            Text("Sign in with \(row.name)’s own CLI on the Tot host, then refresh.").font(.footnote).foregroundStyle(theme.waiting)
        }
        if let message = row.message, row.status != "ready" {
            Text(message.replacingOccurrences(of: "T3 Code settings", with: "Tot settings")).font(.footnote).foregroundStyle(.secondary)
        }
        if row.outdated && !running && (!row.canUpdate || row.incompatible), let latest = row.latestVersion {
            Text("\(versionLabel(latest)) is available. " + (row.incompatible ? "It is not compatible with this Tot Chat build yet."
                 : row.versionMessage ?? "Update it with the app or tool that installed it.")).font(.footnote).foregroundStyle(.secondary)
        }
        if running {
            Text(row.updateProgress ?? "Starting the update").font(.footnote)
        } else if let state = row.update, state.status == "failed" || state.status == "unchanged" {
            if let message = state.message {
                Text(message).font(.footnote).foregroundStyle(state.status == "failed" ? theme.destructive : .secondary)
            }
            if let output = state.output, !output.isEmpty {
                DisclosureGroup("Installer output", isExpanded: $showOutput) {
                    Text(output).font(.caption2.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                }.font(.footnote)
            }
        } else if model.succeeded.contains(row.instanceId) {
            Label("Updated. New sessions use \(row.version.map(versionLabel) ?? "the new version").", systemImage: "checkmark")
                .font(.footnote).foregroundStyle(theme.settled)
        }
        if let error = model.rowErrors[row.instanceId] { Text(error).font(.footnote).foregroundStyle(theme.destructive) }
    }
}

// MARK: - Rows

private struct ProviderSummary: View {
    let row: ProviderRow
    var body: some View {
        HStack(spacing: 12) {
            ProviderMark(driver: row.driver, size: 26)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(row.name).lineLimit(1)
                    if let version = row.version { Text(versionLabel(version)).font(.caption).foregroundStyle(.secondary).monospacedDigit() }
                    if row.inUse { Text("In use").font(.caption2).foregroundStyle(.secondary) }
                }
                StatusLine(row: row)
            }
            Spacer(minLength: 0)
            if row.updateActive { ProgressView() }
            else if row.updateCandidate { Image(systemName: "arrow.down.circle.fill").foregroundStyle(.tint).accessibilityLabel("Update available") }
        }
    }
}

private struct StatusLine: View {
    @Environment(\.conversationTheme) private var theme
    let row: ProviderRow
    var body: some View {
        let (label, tone) = status
        HStack(spacing: 4) {
            Text(label).foregroundStyle(tone)
            if row.installed && row.auth == "authenticated", let auth = row.authLabel {
                Text("· \(auth)").foregroundStyle(.secondary).lineLimit(1)
            }
        }.font(.caption)
    }
    private var status: (String, Color) {
        if !row.installed { return ("Not installed", .secondary) }
        if row.auth == "unauthenticated" { return ("Sign in needed", theme.waiting) }
        if row.auth == "unknown" && row.status != "error" { return (row.driver == "antigravity" ? "Sign-in checked on use" : "Sign-in unverified", theme.mutedForeground) }
        if row.status == "error" { return ("Unavailable", theme.destructive) }
        if row.status == "warning" { return ("Needs attention", theme.waiting) }
        return ("Ready", theme.settled)
    }
}

private struct EnabledToggle: View {
    @Environment(TotStore.self) private var store
    @Environment(ProviderMaintenanceModel.self) private var model
    let row: ProviderRow
    var disabled = false
    @State private var busy = false
    @State private var pending: Bool?
    var body: some View {
        PhoneToggle(row.enabled ? "Disable \(row.name)" : "Enable \(row.name)", isOn: Binding(
            get: { pending ?? row.enabled },
            set: { value in
                pending = value; busy = true
                Task {
                    defer { busy = false; pending = nil }
                    if let api = store.api { _ = await model.change("/api/providers/settings", ["instanceId": row.instanceId, "enabled": value], api: api) }
                }
            }
        ))
        .labelsHidden()
        .disabled(busy || disabled || row.inUse || !model.canWrite(store))
        .accessibilityHint(row.inUse ? "The Tot Chat conversation uses this provider." : "")
    }
}

// MARK: - Model

@MainActor @Observable
private final class ProviderMaintenanceModel {
    enum Phase { case loading, unsupported, unavailable(String), failed(String), ready(ProviderMaintenanceView) }
    var phase: Phase = .loading
    var error: String?
    var checking = false
    var updatingAll = false
    /// Updates started from this phone that the host has not yet reported as running or finished.
    var requested: Set<String> = []
    var succeeded: Set<String> = []
    var rowErrors: [String: String] = [:]
    private var since: [String: Date] = [:]
    private var loading = false

    var view: ProviderMaintenanceView? { if case .ready(let view) = phase { view } else { nil } }
    var polling: Bool { !requested.isEmpty || view?.refreshing == true || view?.providers.contains(where: \.updateActive) == true }

    func canWrite(_ store: TotStore) -> Bool { store.connection?.scopes.contains("settings:write") == true }
    func canUpdate(_ store: TotStore) -> Bool { store.connection?.scopes.contains("t3:connect") == true }

    func updatable(_ rows: [ProviderRow]) -> [ProviderRow] {
        rows.filter { $0.targetVersion == nil && $0.updateCandidate && !requested.contains($0.instanceId) }
    }

    func load(_ api: BackendClient) async {
        guard !loading else { return }
        loading = true; defer { loading = false }
        do {
            if view == nil, let cached: ProviderMaintenanceView = await api.cachedSetting("/api/providers") { accept(cached) }
            accept(try await api.setting("/api/providers"))
        }
        catch TotError.http(404, _) { phase = .unsupported }
        catch is CancellationError {}
        catch let error as URLError where error.code == .cancelled {}
        catch { if view == nil { phase = .failed(error.localizedDescription) } else { self.error = error.localizedDescription } }
    }

    func check(_ api: BackendClient) async {
        checking = true; defer { checking = false }
        await send { try await api.postResult("/api/providers/check", ["automatic": false]) }
    }

    @discardableResult
    func change(_ path: String, _ body: [String: Any], api: BackendClient) async -> Bool {
        await send { try await api.postResult(path, body) }
    }

    func update(_ row: ProviderRow, api: BackendClient) async {
        guard let version = row.targetVersion ?? row.latestVersion, !requested.contains(row.instanceId) else { return }
        requested.insert(row.instanceId); since[row.instanceId] = .now
        succeeded.remove(row.instanceId); rowErrors[row.instanceId] = nil
        do { accept(try await api.postResult("/api/providers/update", ["instanceId": row.instanceId, "version": version])) }
        catch {
            requested.remove(row.instanceId)
            rowErrors[row.instanceId] = error.localizedDescription
            await load(api)
        }
    }

    func updateAll(_ rows: [ProviderRow], api: BackendClient) async {
        updatingAll = true; defer { updatingAll = false }
        for row in rows { await update(row, api: api) }
        let failures = rows.compactMap { row in rowErrors[row.instanceId].map { "\(row.name): \($0)" } }
        if !failures.isEmpty { error = failures.joined(separator: "\n") }
    }

    private func send(_ operation: () async throws -> ProviderMaintenanceView) async -> Bool {
        do { accept(try await operation()); error = nil; return true }
        catch { self.error = error.localizedDescription; return false }
    }

    private func accept(_ next: ProviderMaintenanceView) {
        guard next.available else { phase = .unavailable(next.reason ?? "This host cannot manage providers."); return }
        for id in requested {
            guard let row = next.providers.first(where: { $0.instanceId == id }), let state = row.update else { continue }
            if ["queued", "running"].contains(state.status) { continue }
            // The host may still report an older result until it records this run.
            guard let finished = state.finishedAt.flatMap(parseDate), finished >= (since[id] ?? .distantPast).addingTimeInterval(-2) else {
                if Date.now.timeIntervalSince(since[id] ?? .now) > 30 { requested.remove(id) }
                continue
            }
            requested.remove(id)
            if state.status == "succeeded" { succeeded.insert(id) }
        }
        phase = .ready(next)
    }
}

// MARK: - Host contract (src/shared/provider-maintenance.ts)

private struct ProviderMaintenanceView: Decodable, Sendable {
    struct Host: Decodable, Sendable { let name: String }
    let available: Bool
    let reason: String?
    let refreshing: Bool?
    let refreshError: String?
    let host: Host?
    let updateChecks: Bool
    let lastCheckedAt: String?
    let providers: [ProviderRow]

    enum CodingKeys: CodingKey { case available, reason, refreshing, refreshError, host, updateChecks, lastCheckedAt, providers }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        available = try c.decode(Bool.self, forKey: .available)
        reason = try c.decodeIfPresent(String.self, forKey: .reason)
        refreshing = try c.decodeIfPresent(Bool.self, forKey: .refreshing)
        refreshError = try c.decodeIfPresent(String.self, forKey: .refreshError)
        host = try c.decodeIfPresent(Host.self, forKey: .host)
        updateChecks = try c.decodeIfPresent(Bool.self, forKey: .updateChecks) ?? false
        lastCheckedAt = try c.decodeIfPresent(String.self, forKey: .lastCheckedAt)
        providers = try c.decodeIfPresent([ProviderRow].self, forKey: .providers) ?? []
    }
}

private struct ProviderRow: Decodable, Identifiable, Sendable {
    struct Update: Decodable, Sendable { let status: String; let finishedAt: String?; let message: String?; let output: String? }
    struct Config: Decodable, Sendable { let binaryPath: String; let homePath: String; let launchArgs: String; let customModels: Int; let environment: [String] }
    let instanceId: String
    let driver: String
    let name: String
    let enabled: Bool
    let installed: Bool
    let version: String?
    let status: String
    let auth: String
    let authLabel: String?
    let message: String?
    let latestVersion: String?
    let targetVersion: String?
    let behindLatest: Bool
    let canUpdate: Bool
    let incompatible: Bool
    let versionMessage: String?
    let installationMethod: String?
    let checkedAt: String?
    let update: Update?
    let config: Config?
    let managedBy: String?
    let inUse: Bool
    var id: String { instanceId }

    var updateActive: Bool { ["queued", "running"].contains(update?.status ?? "") }
    var updateCandidate: Bool {
        enabled && installed && (behindLatest || (targetVersion != nil && targetVersion != version))
            && (targetVersion != nil || latestVersion != nil) && canUpdate && !incompatible && !updateActive
    }
    var outdated: Bool { enabled && installed && behindLatest && latestVersion != nil }
    var updateProgress: String? {
        switch update?.status {
        case "queued": update?.message ?? "Waiting for another update to finish"
        case "running": update?.message ?? "Updating"
        default: nil
        }
    }
}

private func versionLabel(_ version: String) -> String { version.hasPrefix("v") ? version : "v" + version }
private func nonEmpty(_ text: String?) -> String? { text.flatMap { $0.isEmpty ? nil : $0 } }
private func parseDate(_ text: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.date(from: text) ?? ISO8601DateFormatter().date(from: text)
}
private func relative(_ text: String) -> String {
    guard let date = parseDate(text) else { return text }
    return date.formatted(.relative(presentation: .named))
}
