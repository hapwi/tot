import SwiftUI

/// Host updates, natively. The hosting computer installs and restarts only after an explicit,
/// version-specific request from a pairing the host grants full control.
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
    @State private var checkingManually = false
    @State private var checked = false
    @State private var startingVersion: String?
    @State private var savingPolicy = false
    @State private var error: String?
    @State private var loadedDevice: String?
    @State private var revision = 0

    private var updating: Bool { view?.activeRequest != nil }
    private var installing: Bool { startingVersion != nil || updating || store.restoringHostUpdate }
    private var waitingForHost: Bool {
        transportInterrupted || (connectionError == nil && store.reconnectingConversation)
    }
    private var checkKey: CheckKey {
        CheckKey(instanceId: view?.instanceId, backend: view?.backendVersion, app: view?.appVersion, channel: view?.channel, updating: updating)
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                updateCard
                if let view {
                    versions(view)
                    if manage || policy != nil || policyError != nil {
                        preferences(view)
                    }
                }
            }
            .frame(maxWidth: 440)
            .padding(.horizontal, 20)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .task(id: store.api?.record.deviceId) {
            manage = false
            guard let api = store.api else { return }
            let machines: Machines? = try? await api.setting("/api/machines")
            if store.api === api, !Task.isCancelled { manage = machines?.host.canManageDevices ?? false }
        }
        .task(id: PollKey(deviceId: store.api?.record.deviceId, requestId: view?.activeRequest?.id)) { await poll() }
        .task(id: checkKey) { await checkLoop() }
        .task(id: view?.instanceId) { await loadPolicy() }
        .refreshable {
            if installing { await load() }
            else { await refresh() }
            await loadPolicy()
        }
    }

    // MARK: Presentation

    private var updateCard: some View {
        VStack(spacing: 18) {
            Image(systemName: badgeSymbol)
                .font(.title)
                .foregroundStyle(badgeTint)
                .frame(width: 64, height: 64)
                .background(badgeTint.opacity(0.12), in: .rect(cornerRadius: 20))
                .accessibilityHidden(true)

            VStack(spacing: 6) {
                Text(headline)
                    .font(.title2.bold())
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("tot.host-updates.status")
                Text(explanation)
                    .font(.subheadline)
                    .foregroundStyle(theme.mutedForeground)
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)

            updateControl
                .frame(minHeight: 56)
            if manage, connectionError == nil, let view, view.instanceId == store.api?.record.instanceId,
               view.failedRequest != nil, let decision = view.blockingDecision {
                VStack(spacing: 6) {
                    Text(decision.label).font(.subheadline.weight(.semibold))
                    Text("\(decision.projectTitle) · \(decision.threadTitle)")
                        .font(.footnote).foregroundStyle(theme.mutedForeground)
                    NavigationLink {
                        WorkerThreadView(worker: decision.worker, decisionRequestID: decision.requestId)
                    } label: {
                        Text(decision.kind == "user_input" ? "Review question" : "Open conversation")
                            .frame(minHeight: 44)
                    }
                    .buttonStyle(.bordered)
                    if decision.kind != "user_input" {
                        Text("If the decision isn’t shown on iPhone, review it on your hosting computer.")
                            .font(.footnote).foregroundStyle(theme.mutedForeground)
                    }
                }
                .multilineTextAlignment(.center)
            }
        }
        .buttonBorderShape(.capsule)
        .padding(20)
        .frame(maxWidth: .infinity)
        .background(theme.card, in: .rect(cornerRadius: 24))
    }

    @ViewBuilder private var updateControl: some View {
        if let progress {
            ProgressView(value: progress) {
                Text("Download progress")
            } currentValueLabel: {
                Text(progress, format: .percent.precision(.fractionLength(0))).monospacedDigit()
            }
            .font(.footnote)
            .progressViewStyle(.linear)
            .tint(theme.foreground)
        } else if installing {
            if let view, !view.available, !transportInterrupted, connectionError == nil {
                Button {
                    Task { await refreshStatus() }
                } label: {
                    Label("Refresh host status", systemImage: "arrow.clockwise")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .disabled(checkingManually)
                .accessibilityIdentifier("tot.host-updates.refresh-status")
            } else if connectionError == nil || transportInterrupted {
                ProgressView().accessibilityHidden(true)
            }
        } else if let version = installOffer {
            let target = view?.latestOffer
            Button {
                Task { await requestUpdate(version, snapshot: target) }
            } label: {
                Label("Install \(version)", systemImage: "arrow.down.circle")
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.borderedProminent)
            .tint(theme.foreground)
            .foregroundStyle(theme.background)
            .disabled(checking)
            .accessibilityIdentifier("tot.host-updates.install")
        } else if store.api != nil {
            Button {
                Task { await refresh() }
            } label: {
                Label {
                    Text("Check for updates")
                } icon: {
                    Image(systemName: "arrow.clockwise")
                        .opacity(checking ? 0 : 1)
                        .overlay {
                            if checking { ProgressView().controlSize(.small).accessibilityHidden(true) }
                        }
                }
                .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.bordered)
            .disabled(checking)
            .accessibilityLabel(checking ? "Checking for updates" : "Check for updates")
            .accessibilityIdentifier("tot.host-updates.check")
        }
    }

    private func versions(_ view: UpdateView) -> some View {
        section("Versions") {
            if let channel = view.channel {
                versionRow("Host channel", channel.capitalized, symbol: "arrow.triangle.branch")
                Divider()
            }
            if let snapshot = view.latestOffer {
                versionRow("Latest build", "#\(snapshot.sequence) · \(snapshot.sourceCommit.prefix(8))", symbol: "hammer")
                Divider()
            }
            versionRow("Tot server", view.backendVersion, symbol: "server.rack")
            Divider()
            versionRow("Hosting app", view.appVersion, symbol: "desktopcomputer")
            if let target = view.activeRequest?.version ?? startingVersion ?? offered,
               target != view.appVersion {
                Divider()
                versionRow("Update version", target, symbol: "arrow.down.circle")
            }
        }
    }

    private func versionRow(_ title: String, _ version: String?, symbol: String) -> some View {
        LabeledContent {
            Text(version ?? "Unavailable")
                .monospacedDigit()
                .foregroundStyle(theme.mutedForeground)
        } label: {
            Label(title, systemImage: symbol)
        }
    }

    private func preferences(_ view: UpdateView) -> some View {
        section("After installation") {
            if manage {
                PhoneToggle("Resume threads after updates", isOn: Binding(
                    get: { policy?.enabled ?? false },
                    set: { enabled in Task { await savePolicy(enabled, instanceId: view.instanceId) } }
                ))
                .disabled(policy?.available != true || policy?.instanceId != view.instanceId || savingPolicy || installing)
            } else if let policy {
                LabeledContent("Resume threads after updates", value: policy.enabled ? "On" : "Off")
            }
            Text(policyError ?? "Eligible work can pick up where it left off after Tot restarts.")
                .font(.footnote)
                .foregroundStyle(policyError == nil ? theme.mutedForeground : theme.destructive)
        }
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(theme.mutedForeground)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 4)
            VStack(alignment: .leading, spacing: 12, content: content)
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(theme.card, in: .rect(cornerRadius: 18))
        }
    }

    private var checking: Bool { checkingManually || checkingInitialVersion }
    private var checkingInitialVersion: Bool {
        store.api != nil && connectionError == nil && !installing && !checked && checkError == nil
    }
    private var failure: String? { error ?? view?.failedRequest.map { $0.error ?? "The host could not finish the update." } }
    private var installOffer: String? {
        guard manage, view?.available == true, connectionError == nil else { return nil }
        return offered
    }
    private var progress: Double? {
        guard !waitingForHost, connectionError == nil, view?.available == true,
              let request = view?.activeRequest, request.phase == "downloading",
              let progress = request.progress, progress.isFinite else { return nil }
        return min(max(progress, 0), 100) / 100
    }

    private var headline: String {
        if store.restoringHostUpdate { return "Restoring your conversation" }
        if let request = view?.activeRequest {
            if transportInterrupted { return "Restarting your Tot host" }
            if connectionError != nil { return "Can’t reach the host" }
            if view?.available != true { return "Waiting for the hosting app" }
            if waitingForHost && request.phase == "installing" { return "Restarting your Tot host" }
            return switch request.phase {
            case "queued": "Preparing the update"
            case "downloading": "Downloading update"
            case "installing" where view?.backendVersion == request.version: "Updating the hosting app"
            default: "Updating the Tot server"
            }
        }
        if startingVersion != nil { return "Starting update" }
        if connectionError != nil || store.api == nil { return "Host unavailable" }
        if checkingInitialVersion { return "Checking for updates" }
        if failure != nil { return "Update didn’t complete" }
        if let offered { return "Tot \(offered) is available" }
        if checkError != nil { return "Couldn’t check for updates" }
        if let view, view.appVersion != view.backendVersion { return "Host version not verified" }
        return "Tot is up to date"
    }

    private var explanation: String {
        if store.restoringHostUpdate { return "The host is back. Tot is syncing your conversation and keeping your draft." }
        if installing {
            if transportInterrupted {
                return "The host is updating. Tot will reconnect and restore your conversation automatically."
            }
            if let connectionError { return connectionError }
            if view?.available == false {
                return "This host still has your update request, but the hosting app isn’t responding. Open Tot on that computer, then refresh this status."
            }
            if waitingForHost && view?.activeRequest?.phase == "installing" {
                return "The host is updating. Tot will reconnect and restore your conversation automatically."
            }
            if let request = view?.activeRequest, request.phase == "installing",
               let detail = request.detail, !detail.isEmpty {
                return detail
            }
            if let version = view?.activeRequest?.version ?? startingVersion {
                return "Tot \(version) is being installed on your hosting computer. You can leave this screen while it finishes."
            }
        }
        if let connectionError { return connectionError }
        if store.api == nil { return "Connect this iPhone to your Tot host to check for updates." }
        if checkingInitialVersion { return "Looking for the latest Tot release for your hosting computer." }
        if let failure {
            if installOffer != nil { return "\(failure) Retrying restarts Tot on your hosting computer." }
            return failure
        }
        if offered != nil {
            if !manage { return "Chat and control access is required to install updates from this device." }
            if view?.available != true { return "Open Tot on the hosting computer to install the update." }
            return policy?.enabled == true
                ? "Install on your hosting computer and restart Tot. Eligible threads will resume after the restart."
                : "Install on your hosting computer and restart Tot. Active threads must finish first."
        }
        if let checkError { return checkError }
        if view?.appVersion != view?.backendVersion { return "Open Tot on the hosting computer to verify the installed version." }
        if let version = view?.appVersion { return "Tot \(version) is running on your hosting computer." }
        return "Your hosting computer has the latest version of Tot."
    }

    private var badgeSymbol: String {
        if installing { return "arrow.down.circle" }
        if connectionError != nil || store.api == nil { return "wifi.slash" }
        if checkingInitialVersion { return "arrow.clockwise" }
        if failure != nil || (checkError != nil && offered == nil) { return "exclamationmark.triangle" }
        if offered != nil { return "arrow.down.circle" }
        if view?.appVersion != view?.backendVersion { return "desktopcomputer" }
        return "checkmark.circle"
    }

    private var badgeTint: Color {
        switch badgeSymbol {
        case "exclamationmark.triangle", "wifi.slash": theme.destructive
        case "checkmark.circle": theme.settled
        default: theme.foreground
        }
    }

    // MARK: Loading

    /// Poll every second during an update and every ten seconds otherwise, only while visible.
    private func poll() async {
        guard let api = store.api else { return }
        if loadedDevice != api.record.deviceId {
            loadedDevice = api.record.deviceId
            offered = nil
            checked = false
            checkError = nil
            policy = nil
            policyError = nil
            error = nil
            connectionError = nil
            transportInterrupted = false
            if let receipt = receipt(for: api) {
                view = receipt.view
                if !store.hasObservedLiveHostUpdate && store.phase != "Connected" {
                    store.observeHostUpdate(receipt.view.hostNotice)
                }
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
            let status: UpdateView = try await api.setting("/api/host-app-update")
            let next: UpdateView
            if status.failedRequest != nil, api.record.fullControl {
                next = (try? await api.get("/api/host-app-update?reviewDecision=1")) ?? status
            } else {
                next = status
            }
            guard store.api === api, next.instanceId == api.record.instanceId,
                  reading == revision, !Task.isCancelled else { return }
            if view?.backendVersion != next.backendVersion || view?.appVersion != next.appVersion || view?.channel != next.channel {
                offered = nil
                checked = false
                checkError = nil
            }
            view = next
            if next.channel == "latest" {
                offered = next.latestOffer?.version
                checked = true
                checkError = next.latestError ?? (next.latestChecked == true ? nil : "Open Tot on the hosting computer to check the Latest channel.")
            }
            connectionError = nil
            transportInterrupted = false
            remember(next, for: api)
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

    private func refreshStatus() async {
        guard !checkingManually else { return }
        checkingManually = true
        defer { checkingManually = false }
        await load()
    }

    private func refresh() async {
        guard !checkingManually, !installing else { return }
        checkingManually = true
        defer { checkingManually = false }
        error = nil
        await load()
        if connectionError == nil { await check(refresh: true) }
    }

    private func checkLoop() async {
        guard !updating, view != nil else { return }
        while !Task.isCancelled {
            if !checkingManually { await check() }
            try? await Task.sleep(for: .seconds(60))
        }
    }

    private func check(refresh: Bool = false) async {
        guard let api = store.api, let view, !installing else { return }
        if view.channel == "latest" {
            if !refresh { await load() }
            return
        }
        let key = checkKey
        var components = URLComponents()
        components.path = "/api/desktop-updates"
        components.queryItems = [URLQueryItem(name: "current", value: view.backendVersion)]
        if refresh { components.queryItems?.append(URLQueryItem(name: "refresh", value: "1")) }
        guard let path = components.string else { return }
        do {
            let release: Release = try await api.get(path)
            guard store.api === api, checkKey == key, !installing, !Task.isCancelled, refresh || !checkingManually else { return }
            if let version = release.version, release.available || (version == view.backendVersion && view.appVersion != version) {
                offered = version
            } else { offered = nil }
            checked = true
            checkError = nil
        } catch {
            guard store.api === api, checkKey == key, !installing, !Task.isCancelled, refresh || !checkingManually else { return }
            if refresh { offered = nil }
            checkError = error.localizedDescription
        }
    }

    /// Tapping the versioned Install button is the explicit request to install and restart.
    private func requestUpdate(_ version: String, snapshot: UpdateView.Snapshot?) async {
        guard !installing, !checkingManually, installOffer == version,
              let api = store.api, let view else { return }
        startingVersion = version
        error = nil
        defer { startingVersion = nil }
        do {
            guard snapshot == view.latestOffer, (view.channel == "latest") == (snapshot != nil) else {
                error = "The host update changed. Check for updates again."
                return
            }
            var body: [String: Any] = ["version": version, "instanceId": view.instanceId]
            if let snapshot {
                body["snapshot"] = ["version": snapshot.version, "sourceCommit": snapshot.sourceCommit,
                                    "sequence": snapshot.sequence] as [String: Any]
            }
            let next: UpdateView = try await api.postResult("/api/host-app-update", body)
            guard store.api === api else { return }
            revision += 1
            self.view = next
            offered = nil
            error = nil
            connectionError = nil
            transportInterrupted = false
            remember(next, for: api)
        } catch {
            guard store.api === api else { return }
            if case TotError.http(let status, _) = error, status == 409 {
                // The offer or host may have changed since it was displayed. Recheck before allowing another install.
                offered = nil
            }
            self.error = error.localizedDescription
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
        store.observeHostUpdate(next.hostNotice)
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
        guard manage, !savingPolicy, !installing, policy?.available == true, let api = store.api else { return }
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
    struct Snapshot: Codable, Equatable, Sendable {
        let version, sourceCommit: String
        let sequence: Int
    }
    let channel: String?
    let latestChecked: Bool?
    let latestError: String?
    let latestOffer: Snapshot?
    struct Request: Codable, Equatable, Sendable {
        let id: String
        let version: String
        let phase: String
        let error: String?
        let detail: String?
        let progress: Double?
    }
    struct Decision: Codable, Equatable, Sendable {
        let environmentId, projectTitle, threadId, threadTitle, requestId, kind: String
        var label: String {
            switch kind {
            case "user_input": "Pending question"
            case "command", "file_change", "approval": "Pending approval"
            default: "Pending provider decision"
            }
        }
        var worker: WorkerReference {
            WorkerReference(threadId: threadId, environmentId: environmentId, title: threadTitle,
                            status: "waiting", projectTitle: projectTitle)
        }
    }
    let instanceId: String
    let backendVersion: String
    let appVersion: String?
    let available: Bool
    let request: Request?
    let blockingDecision: Decision?
    var hostNotice: BackendClient.HostUpdateNotice {
        let tracked: BackendClient.HostUpdateNotice.Request?
        if let request, let phase = BackendClient.HostUpdateNotice.Request.Phase(rawValue: request.phase),
           phase != .completed || (backendVersion == request.version && appVersion == request.version),
           phase == .completed || phase == .error || phase == .installing ||
               backendVersion != request.version || appVersion != request.version {
            tracked = .init(id: request.id, version: request.version, phase: phase)
        } else { tracked = nil }
        return .init(instanceId: instanceId, request: tracked)
    }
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
    let channel: String?
    let updating: Bool
}
