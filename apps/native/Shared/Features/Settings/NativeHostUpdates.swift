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
                    versionRow(view)
                    if manage && !updating { updateAction(view) }
                } else {
                    if let connectionError {
                        Text(connectionError).foregroundStyle(.secondary)
                    } else {
                        ProgressView("Checking host version…")
                    }
                }
            }.listRowBackground(theme.card)
            if let view {
                Section { recoveryRow(view) }.listRowBackground(theme.card)
            }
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

    private func versionRow(_ view: UpdateView) -> some View {
        let download = !waitingForHost && connectionError == nil && view.available && view.activeRequest?.phase == "downloading"
        let progress = download ? view.activeRequest?.progress.flatMap { $0.isFinite ? min(max($0, 0), 100) : nil } : nil
        let failure = view.request?.phase == "error" || (!updating && checkError != nil)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Image(systemName: "desktopcomputer")
                    .font(.title3)
                    .frame(width: 24)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(versionTitle(view)).font(.tot(.headline))
                    if progress == nil, let status = status(view) {
                        Text(status).font(.tot(.footnote))
                            .foregroundStyle(failure ? theme.destructive : .secondary)
                            .accessibilityIdentifier("tot.host-updates.status")
                    }
                }
                Spacer(minLength: 0)
                if progress == nil && updating && (connectionError == nil || transportInterrupted) {
                    ProgressView().controlSize(.small).accessibilityLabel("Host update in progress")
                }
            }
            if let progress {
                ProgressView(value: progress, total: 100) {
                    Text("Downloading")
                } currentValueLabel: {
                    Text("\(Int(progress))%").monospacedDigit()
                }
                .font(.tot(.footnote, weight: .medium))
                .tint(theme.foreground)
            }
        }.padding(.vertical, 4)
    }

    private func updateAction(_ view: UpdateView) -> some View {
        let canInstall = offered != nil && connectionError == nil && view.available
        return Button {
            if canInstall { confirming = true }
            else { Task { busy = true; await load(); await check(); busy = false } }
        } label: {
            HStack(spacing: 12) {
                Image(systemName: canInstall ? "arrow.down.circle" : "arrow.clockwise")
                    .frame(width: 24)
                    .accessibilityHidden(true)
                Text(canInstall ? "Update now" : "Check for updates")
                    .font(.tot(.body, weight: .semibold))
                Spacer(minLength: 0)
                if busy {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .foregroundStyle(theme.foreground)
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    @ViewBuilder private func recoveryRow(_ view: UpdateView) -> some View {
        let detail = VStack(alignment: .leading, spacing: 2) {
            Text("Resume threads after updates").font(.tot(.body))
            if let policyError { Text(policyError).font(.tot(.footnote)).foregroundStyle(theme.destructive) }
        }
        if manage {
            PhoneToggle(isOn: Binding(get: { policy?.enabled ?? false }, set: { enabled in Task { await savePolicy(enabled, instanceId: view.instanceId) } })) { detail }
                .disabled(policy?.available != true || policy?.instanceId != view.instanceId || savingPolicy || updating)
        } else if let policy {
            LabeledContent("Resume threads after updates", value: policy.enabled ? "On" : "Off")
        } else if let policyError {
            Text(policyError).font(.tot(.footnote)).foregroundStyle(theme.destructive)
        }
    }

    // MARK: Status text

    private func versionTitle(_ view: UpdateView) -> String {
        if let request = view.activeRequest { return "Updating to \(request.version)" }
        if let offered { return "Tot \(offered) is available" }
        guard let app = view.appVersion else { return "Tot version unavailable" }
        return app != view.backendVersion ? "Update incomplete" : "Version \(view.backendVersion)"
    }

    private func status(_ view: UpdateView) -> String? {
        if waitingForHost && updating { return "Reconnecting…" }
        if let connectionError { return connectionError }
        if let request = view.activeRequest {
            if !view.available { return request.phase == "installing" ? "Restarting Tot…" : "Waiting for the host…" }
            return switch request.phase {
            case "queued": "Preparing…"
            case "downloading": "Downloading…"
            default: "Installing…"
            }
        }
        if view.request?.phase == "error" { return view.request?.error ?? "Update failed." }
        if let checkError { return checkError }
        if !manage { return "Chat and control access required to update." }
        if !view.available { return "Open Tot on the host to update." }
        return offered == nil ? nil : "Installed version \(view.backendVersion)"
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
