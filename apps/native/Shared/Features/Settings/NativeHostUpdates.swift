import SwiftUI

/// Host updates, natively. The hosting computer installs and restarts only after an explicit,
/// confirmed request from a pairing the host grants full control; this view never installs itself.
struct NativeHostUpdates: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @State private var view: UpdateView?
    @State private var offered: String?
    @State private var checkError: String?
    @State private var connectionError: String?
    @State private var policy: Policy?
    @State private var policyError: String?
    @State private var manage = false
    @State private var busy = false
    @State private var savingPolicy = false
    @State private var confirming = false
    @State private var error: String?
    /// The request this pairing started; its verified completion refreshes the conversation once.
    @State private var started: (id: String, instanceId: String)?
    @State private var revision = 0

    private var updating: Bool { view?.request.map { !["completed", "error"].contains($0.phase) } ?? false }

    var body: some View {
        List {
            if let error {
                Section { Text(error).foregroundStyle(theme.destructive) }.listRowBackground(theme.card)
            }
            Section {
                if let view {
                    versionRow(view)
                    recoveryRow(view)
                } else {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Tot").font(.tot(.body))
                        Text(connectionError ?? "Reading host version…").font(.tot(.footnote)).foregroundStyle(.secondary)
                    }
                }
            } header: { Text("Hosting computer") } footer: {
                Text("Tot for \(TotPlatform.deviceName) uses its own version and build number.")
            }.listRowBackground(theme.card)
        }
        .phoneListSurface()
        .navigationTitle("Host updates").navigationBarTitleDisplayMode(.inline)
        .task(id: store.api?.record.deviceId) { await poll() }
        .task(id: CheckKey(instanceId: view?.instanceId, backend: view?.backendVersion, app: view?.appVersion, updating: updating)) { await checkLoop() }
        .task(id: view?.instanceId) { await loadPolicy() }
        .refreshable { await load(); await check(); await loadPolicy() }
        .confirmationDialog("Update the hosting computer to \(offered ?? "the latest version")?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Update and restart Tot") { Task { await requestUpdate() } }
            Button("Not now", role: .cancel) {}
        } message: {
            Text(policy?.enabled == true
                 ? "Tot on \(hostLabel) downloads the update, installs it and restarts. Eligible work is saved and resumes; stops and pending decisions stay in place."
                 : "Tot on \(hostLabel) downloads the update, installs it and restarts. Active threads must finish first.")
        }
    }

    private var hostLabel: String { store.connection.flatMap { URL(string: $0.endpoint)?.host() } ?? "the hosting computer" }

    // MARK: Rows

    @ViewBuilder private func versionRow(_ view: UpdateView) -> some View {
        let progress = updating && connectionError == nil && view.available && view.request?.phase == "downloading" ? view.request?.progress : nil
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(versionTitle(view)).font(.tot(.body))
                    HStack(spacing: 6) {
                        if updating && progress == nil { ProgressView().controlSize(.mini) }
                        Text(message(view)).font(.tot(.footnote)).foregroundStyle(view.request?.phase == "error" ? theme.destructive : .secondary)
                    }
                    if !updating, let checkError { Text(checkError).font(.tot(.footnote)).foregroundStyle(theme.destructive) }
                }
                Spacer()
                if let progress {
                    Text("\(Int(progress))%").font(.tot(.subheadline, weight: .medium)).monospacedDigit()
                } else if manage && !updating {
                    Button {
                        if offered != nil { confirming = true } else { Task { busy = true; await check(); busy = false } }
                    } label: {
                        if busy { ProgressView().controlSize(.small) } else { Text(offered != nil ? "Update to latest" : "Check for updates") }
                    }
                    .buttonStyle(.bordered).controlSize(.small)
                    .disabled(busy || !view.available)
                }
            }
            if let progress {
                ProgressView(value: min(max(progress, 0), 100), total: 100).accessibilityLabel("Host update download")
            }
        }.padding(.vertical, 2)
    }

    @ViewBuilder private func recoveryRow(_ view: UpdateView) -> some View {
        let description: String = if let policy {
            policy.enabled ? "Save eligible work before restarting, then resume it automatically. Stops and pending decisions stay in place."
                : "When off, active threads must finish before Tot can update."
        } else if policyError != nil { "Thread recovery settings are unavailable on this host." }
        else { "Reading this host's thread recovery setting…" }
        let detail = VStack(alignment: .leading, spacing: 2) {
            Text("Resume working threads after updates").font(.tot(.body))
            Text(description).font(.tot(.footnote)).foregroundStyle(.secondary)
            if let paused = policy?.pausedProjects, paused > 0 {
                Text("\(paused) \(paused == 1 ? "project has" : "projects have") automatic continuation turned off. Those settings are preserved.")
                    .font(.tot(.footnote)).foregroundStyle(.secondary)
            }
            if let policyError { Text(policyError).font(.tot(.footnote)).foregroundStyle(theme.destructive) }
        }
        if manage {
            PhoneToggle(isOn: Binding(get: { policy?.enabled ?? false }, set: { enabled in Task { await savePolicy(enabled, instanceId: view.instanceId) } })) { detail }
                .disabled(policy?.available != true || policy?.instanceId != view.instanceId || savingPolicy || updating)
        } else {
            detail
        }
    }

    // MARK: Status text (mirrors the desktop host-update status)

    private func versionTitle(_ view: UpdateView) -> String {
        if let request = view.request, !["completed", "error"].contains(request.phase) { return "Updating to \(request.version)" }
        guard let app = view.appVersion else { return "Tot version unavailable" }
        return app != view.backendVersion ? "Update incomplete" : "Version \(view.backendVersion)"
    }

    private func message(_ view: UpdateView) -> String {
        if let connectionError { return connectionError }
        if let request = view.request {
            if request.phase == "error" { return request.error ?? "The host update failed. Check for updates to retry." }
            if request.phase != "completed" {
                if !view.available {
                    return request.phase == "installing" ? "Restarting Tot on the hosting computer. It reconnects on its own."
                        : "Waiting for Tot on the hosting computer to pick up the update. Keep it open there; your request is saved."
                }
                if request.phase == "downloading", request.progress != nil { return "Downloading the update…" }
                if let detail = request.detail { return detail }
                return switch request.phase {
                case "queued": "Waiting for the host to start the update…"
                case "downloading": "The host is downloading the update…"
                default: "Installing the update…"
                }
            }
        }
        if let app = view.appVersion, app != view.backendVersion { return "The Tot update did not finish. Check for updates to retry." }
        if let offered { return "Outdated · Version \(offered) is available." }
        if let request = view.request, completed(view, id: request.id, instanceId: view.instanceId) { return "Tot was updated to \(request.version)." }
        if !manage { return "Updating the host needs a device with chat and control." }
        return view.available ? "Check for a newer version of Tot." : "Open Tot on the hosting computer to enable updates."
    }

    private func completed(_ view: UpdateView, id: String, instanceId: String) -> Bool {
        guard let request = view.request else { return false }
        return view.instanceId == instanceId && request.id == id && request.phase == "completed"
            && view.backendVersion == request.version && view.appVersion == request.version
    }

    // MARK: Loading

    /// Poll every second during an update and every ten seconds otherwise, only while visible.
    private func poll() async {
        view = nil; offered = nil; policy = nil; started = nil; error = nil
        if let api = store.api {
            view = await api.cachedSetting("/api/host-app-update")
            policy = await api.cachedSetting("/api/host-app-update-policy")
            let machines: Machines? = try? await api.setting("/api/machines")
            manage = machines?.host.canManageDevices ?? false
        }
        while !Task.isCancelled {
            await load()
            try? await Task.sleep(for: .seconds(updating ? 1 : 10))
        }
    }

    private func load() async {
        guard let api = store.api else { return }
        let reading = revision
        do {
            let next: UpdateView = try await api.setting("/api/host-app-update")
            guard store.api === api, reading == revision else { return }
            view = next
            connectionError = nil
            if let started, completed(next, id: started.id, instanceId: started.instanceId) {
                self.started = nil
                store.reconnect()
            } else if next.request?.phase == "error" { started = nil }
        } catch {
            guard store.api === api, reading == revision else { return }
            if case TotError.http(let status, _) = error, status == 404 {
                connectionError = "This host needs an initial update on its hosting computer before it supports remote updates."
            } else if case TotError.http(let status, _) = error, [401, 403].contains(status) {
                connectionError = "Your connection no longer has access. Pair this \(TotPlatform.deviceName) again."
            } else {
                connectionError = "Cannot reach the hosting computer. Reconnecting…"
            }
        }
    }

    private func checkLoop() async {
        guard !updating, view != nil else { return }
        while !Task.isCancelled {
            await check()
            try? await Task.sleep(for: .seconds(60))
        }
    }

    private func check() async {
        guard let api = store.api, let view else { return }
        var components = URLComponents()
        components.path = "/api/desktop-updates"
        components.queryItems = [URLQueryItem(name: "current", value: view.backendVersion)]
        guard let path = components.string else { return }
        do {
            let release: Release = try await api.get(path)
            guard store.api === api, self.view?.instanceId == view.instanceId else { return }
            if let version = release.version, release.available || (version == view.backendVersion && view.appVersion != version) {
                offered = version
            } else { offered = nil }
            checkError = nil
        } catch {
            if store.api === api { checkError = error.localizedDescription }
        }
    }

    /// Runs only from the confirmation dialog: the explicit approval to install and restart.
    private func requestUpdate() async {
        guard manage, !busy, let api = store.api, let view, let version = offered else { return }
        busy = true; defer { busy = false }
        do {
            let next: UpdateView = try await api.postResult("/api/host-app-update", ["version": version, "latest": true, "instanceId": view.instanceId])
            guard store.api === api else { return }
            revision += 1
            self.view = next
            offered = nil
            error = nil
            if let request = next.request, !["completed", "error"].contains(request.phase) { started = (request.id, next.instanceId) }
        } catch {
            if store.api === api { self.error = error.localizedDescription }
        }
    }

    private func loadPolicy() async {
        guard let api = store.api, let instanceId = view?.instanceId, !savingPolicy else { return }
        do {
            let next: Policy = try await api.setting("/api/host-app-update-policy")
            guard store.api === api, next.instanceId == instanceId else { return }
            policy = next
            policyError = nil
        } catch {
            if store.api === api { policyError = error.localizedDescription }
        }
    }

    private func savePolicy(_ enabled: Bool, instanceId: String) async {
        guard manage, !savingPolicy, !updating, policy?.available == true, let api = store.api else { return }
        savingPolicy = true; defer { savingPolicy = false }
        do {
            let next: Policy = try await api.postResult("/api/host-app-update-policy", ["instanceId": instanceId, "enabled": enabled])
            guard store.api === api, next.instanceId == instanceId else { return }
            policy = next
            policyError = nil
        } catch {
            if store.api === api { policyError = error.localizedDescription }
        }
    }
}

// MARK: - Host contracts (GET /api/host-app-update, /api/host-app-update-policy, /api/desktop-updates)

private struct UpdateView: Decodable, Sendable {
    struct Request: Decodable, Sendable {
        let id: String
        let version: String
        let phase: String
        let error: String?
        let detail: String?
        let progress: Double?
    }
    let instanceId: String
    let backendVersion: String
    let appVersion: String?
    let available: Bool
    let request: Request?
}

private struct Policy: Decodable, Sendable {
    let instanceId: String
    let available: Bool
    let enabled: Bool
    let pausedProjects: Int
}

private struct Release: Decodable, Sendable {
    let available: Bool
    let version: String?
}

private struct Machines: Decodable, Sendable {
    struct Host: Decodable, Sendable { let canManageDevices: Bool }
    let host: Host
}

private struct CheckKey: Equatable {
    let instanceId: String?
    let backend: String?
    let app: String?
    let updating: Bool
}
