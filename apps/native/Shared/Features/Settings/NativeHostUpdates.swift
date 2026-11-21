import SwiftUI

/// Host updates, natively. The hosting computer installs and restarts only after an explicit,
/// confirmed request from a pairing the host grants full control; this view never installs itself.
struct NativeHostUpdates: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @AppStorage("Tot.hostUpdateReceipt") private var receiptData: Data?
    @State private var view: UpdateView?
    @State private var offered: String?
    @State private var checkError: String?
    @State private var connectionError: String?
    @State private var transportInterrupted = false
    @State private var policy: Policy?
    @State private var policyError: String?
    @State private var manage = false
    @State private var busy = false
    @State private var savingPolicy = false
    @State private var confirming = false
    @State private var error: String?
    @State private var loadedDevice: String?
    @State private var revision = 0

    private var updating: Bool { view?.activeRequest != nil }
    private var waitingForHost: Bool {
        transportInterrupted || (connectionError == nil && store.reconnectingConversation)
    }

    var body: some View {
        List {
            if let error {
                Section { Text(error).foregroundStyle(theme.destructive) }.listRowBackground(theme.card)
            }
            Section {
                if let view {
                    versionCard(view)
                } else {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Tot").font(.tot(.body))
                        Text(connectionError ?? "Reading host version…").font(.tot(.footnote)).foregroundStyle(.secondary)
                    }
                }
            } header: { Text("Hosting computer") }.listRowBackground(theme.card)
            Section {
                if let view { recoveryRow(view) }
            } header: { Text("After updating") } footer: {
                Text("Tot for \(TotPlatform.deviceName) uses its own version and build number.")
                    .font(.tot(.footnote))
            }.listRowBackground(theme.card)
        }
        .phoneListSurface()
        .navigationTitle("Host updates").navigationBarTitleDisplayMode(.inline)
        .task(id: store.api?.record.deviceId) {
            manage = false
            guard let api = store.api else { return }
            let machines: Machines? = try? await api.setting("/api/machines")
            if store.api === api, !Task.isCancelled { manage = machines?.host.canManageDevices ?? false }
        }
        .task(id: PollKey(deviceId: store.api?.record.deviceId, requestId: view?.activeRequest?.id)) { await poll() }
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

    private func versionCard(_ view: UpdateView) -> some View {
        let download = !waitingForHost && connectionError == nil && view.available && view.activeRequest?.phase == "downloading"
        let progress = download ? view.activeRequest?.progress.flatMap { $0.isFinite ? min(max($0, 0), 100) : nil } : nil
        let canInstall = offered != nil && connectionError == nil && view.available
        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 13) {
                Image(systemName: updating || offered != nil ? "arrow.down.circle" : "desktopcomputer")
                    .font(.system(size: 25, weight: .medium))
                    .frame(width: 52, height: 52)
                    .background(theme.foreground.opacity(0.09), in: .rect(cornerRadius: 13))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(versionTitle(view)).font(.tot(.headline)).accessibilityAddTraits(.isHeader)
                    Text(message(view)).font(.tot(.subheadline))
                        .foregroundStyle(view.request?.phase == "error" ? theme.destructive : .secondary)
                        .accessibilityIdentifier("tot.host-updates.status")
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if let progress {
                ProgressView(value: progress, total: 100) {
                    Text("Downloading")
                } currentValueLabel: {
                    Text("\(Int(progress))%").monospacedDigit()
                }.font(.tot(.footnote, weight: .medium))
            } else if updating && (connectionError == nil || transportInterrupted) {
                ProgressView().controlSize(.small).accessibilityLabel("Host update in progress")
            } else if manage && !updating {
                Button {
                    if canInstall { confirming = true }
                    else { Task { busy = true; await load(); await check(); busy = false } }
                } label: {
                    HStack {
                        if busy { ProgressView().controlSize(.small) }
                        Text(canInstall ? "Update to latest" : "Check for updates")
                    }.frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(busy)
            }
            if !updating, let checkError { Text(checkError).font(.tot(.footnote)).foregroundStyle(theme.destructive) }
        }.padding(.vertical, 8)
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
        if let request = view.activeRequest { return "Updating to \(request.version)" }
        if let offered { return "Tot \(offered) is available" }
        guard let app = view.appVersion else { return "Tot version unavailable" }
        return app != view.backendVersion ? "Update incomplete" : "Version \(view.backendVersion)"
    }

    private func message(_ view: UpdateView) -> String {
        if waitingForHost, view.activeRequest != nil {
            return "Waiting for Tot to reconnect. Update progress will refresh when the host is reachable."
        }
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
        if offered != nil { return "Version \(view.backendVersion) is installed on the hosting computer." }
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
        guard let api = store.api else { return }
        if loadedDevice != api.record.deviceId {
            loadedDevice = api.record.deviceId
            offered = nil; policy = nil; error = nil; connectionError = nil; transportInterrupted = false
            if let receipt = receipt(for: api) {
                view = receipt.view
            } else {
                view = nil
                let cached: UpdateView? = await api.cachedSetting("/api/host-app-update")
                guard !Task.isCancelled, store.api === api else { return }
                view = cached
            }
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
            guard store.api === api, reading == revision, !Task.isCancelled else { return }
            let previous = view?.activeRequest
            view = next
            connectionError = nil
            transportInterrupted = false
            remember(next, for: api)
            if let previous, completed(next, id: previous.id, instanceId: api.record.instanceId) {
                store.reconnect()
            }
        } catch {
            guard store.api === api, reading == revision, !Task.isCancelled else { return }
            transportInterrupted = false
            if case TotError.http(let status, _) = error, status == 404 {
                connectionError = "This host needs an initial update on its hosting computer before it supports remote updates."
            } else if case TotError.http(let status, _) = error, [401, 403].contains(status) {
                connectionError = "Your connection no longer has access. Pair this \(TotPlatform.deviceName) again."
                if receipt(for: api) != nil { receiptData = nil }
            } else {
                connectionError = "Cannot reach the hosting computer. Reconnecting…"
                transportInterrupted = true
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
        guard manage, !busy, let api = store.api, let view, view.available, let version = offered else { return }
        busy = true; defer { busy = false }
        do {
            let next: UpdateView = try await api.postResult("/api/host-app-update", ["version": version, "latest": true, "instanceId": view.instanceId])
            guard store.api === api else { return }
            revision += 1
            self.view = next
            offered = nil
            error = nil
            connectionError = nil
            transportInterrupted = false
            remember(next, for: api)
        } catch {
            if store.api === api { self.error = error.localizedDescription }
        }
    }

    private func receipt(for api: BackendClient) -> UpdateReceipt? {
        guard let receiptData,
              let saved = try? JSONDecoder().decode(UpdateReceipt.self, from: receiptData),
              saved.deviceId == api.record.deviceId,
              saved.view.instanceId == api.record.instanceId,
              saved.view.activeRequest != nil else { return nil }
        return saved
    }

    private func remember(_ next: UpdateView, for api: BackendClient) {
        guard next.instanceId == api.record.instanceId else { return }
        let saved = receipt(for: api)
        if next.activeRequest != nil, saved?.view != next {
            receiptData = try? JSONEncoder().encode(UpdateReceipt(deviceId: api.record.deviceId, view: next))
        } else if next.activeRequest == nil, saved != nil {
            receiptData = nil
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

private struct UpdateView: Codable, Equatable, Sendable {
    struct Request: Codable, Equatable, Sendable {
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
    var activeRequest: Request? { request.flatMap { ["queued", "downloading", "installing"].contains($0.phase) ? $0 : nil } }
}

private struct UpdateReceipt: Codable {
    let deviceId: String
    let view: UpdateView
}

private struct PollKey: Equatable {
    let deviceId: String?
    let requestId: String?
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
