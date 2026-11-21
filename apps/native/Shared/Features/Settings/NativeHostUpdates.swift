import SwiftUI

/// Host updates, natively. The hosting computer installs and restarts only after an explicit,
/// confirmed request from a pairing the host grants full control; this view never installs itself.
struct NativeHostUpdates: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
        ScrollView {
            VStack(spacing: 26) {
                if let view {
                    updateStatus(view)
                    if !updating && !busy && manage { updateAction(view) }
                    Divider()
                    recoveryRow(view)
                } else if let connectionError {
                    Text(connectionError)
                        .font(.tot(.subheadline))
                        .foregroundStyle(theme.mutedForeground)
                } else {
                    updateProgress("Checking host version…")
                }
            }
            .frame(maxWidth: 400)
            .padding(.horizontal, 24)
            .padding(.vertical, 32)
            .frame(maxWidth: .infinity)
        }
        .background(theme.background)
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

    private func updateStatus(_ view: UpdateView) -> some View {
        let download = !waitingForHost && connectionError == nil && view.available && view.activeRequest?.phase == "downloading"
        let progress = download ? view.activeRequest?.progress.flatMap { $0.isFinite ? min(max($0, 0), 100) / 100 : nil } : nil
        let failure = error != nil || view.failedRequest != nil || (!updating && checkError != nil)
        return VStack(spacing: 12) {
            Image(systemName: "desktopcomputer")
                .font(.system(size: 28, weight: .regular))
                .frame(width: 64, height: 64)
                .background(theme.card, in: .rect(cornerRadius: 18))
                .accessibilityHidden(true)

            Text(versionTitle(view))
                .font(.tot(.title2, weight: .semibold))
                .accessibilityAddTraits(.isHeader)

            if updating && (connectionError == nil || transportInterrupted) {
                updateProgress(status(view) ?? "Updating…", value: progress)
                    .padding(.top, 6)
            } else if busy {
                updateProgress(offered == nil ? "Checking for updates…" : "Starting update…")
                    .padding(.top, 6)
            } else if let message = error ?? status(view) {
                Text(message)
                    .font(.tot(.subheadline))
                    .foregroundStyle(failure ? theme.destructive : theme.mutedForeground)
                    .accessibilityIdentifier("tot.host-updates.status")
            }
        }
        .multilineTextAlignment(.center)
    }

    private func updateProgress(_ label: String, value: Double? = nil) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text(label)
                Spacer(minLength: 8)
                if let value {
                    Text(value, format: .percent.precision(.fractionLength(0))).monospacedDigit()
                }
            }
            .font(.tot(.footnote, weight: .medium))
            .foregroundStyle(theme.mutedForeground)

            if let value {
                ProgressView(value: value)
                    .progressViewStyle(.linear)
                    .tint(theme.foreground)
            } else {
                GeometryReader { proxy in
                    let segment = proxy.size.width * 0.25
                    TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { timeline in
                        let phase = timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.6) / 1.6
                        Capsule()
                            .fill(theme.foreground)
                            .frame(width: segment)
                            .offset(x: reduceMotion ? (proxy.size.width - segment) / 2 : (proxy.size.width + segment) * phase - segment)
                    }
                }
                .frame(height: 4)
                .background(theme.border)
                .clipShape(Capsule())
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(value.map { $0.formatted(.percent.precision(.fractionLength(0))) } ?? "")
        .accessibilityIdentifier("tot.host-updates.status")
    }

    private func updateAction(_ view: UpdateView) -> some View {
        let canInstall = offered != nil && connectionError == nil && view.available
        return Button {
            if canInstall { confirming = true }
            else {
                Task {
                    busy = true
                    error = nil
                    await load()
                    await check()
                    busy = false
                }
            }
        } label: {
            Text(canInstall ? "Update now" : "Check for updates")
                .font(.tot(.body, weight: .semibold))
                .foregroundStyle(canInstall ? theme.background : theme.foreground)
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(canInstall ? theme.foreground : theme.card, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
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
        if let offered { return "Tot \(offered) available" }
        guard let app = view.appVersion else { return "Tot version unavailable" }
        return app != view.backendVersion ? "Update incomplete" : "Tot \(view.backendVersion)"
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
        if let failed = view.failedRequest { return failed.error ?? "Update failed." }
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
    var failedRequest: Request? {
        guard let request, request.phase == "error" else { return nil }
        // Also handle paired hosts that still return attempts superseded by an installation.
        return appVersion == backendVersion && request.version == backendVersion ? nil : request
    }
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
