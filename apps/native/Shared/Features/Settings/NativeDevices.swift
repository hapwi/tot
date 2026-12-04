import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI

/// Host & devices, natively: this host, paired devices, where work runs and linked Tot hosts.
/// The host decides what this pairing may change (`canManageDevices`); the phone never infers it.
struct NativeDevices: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.openURL) private var openURL
    @State private var host: HostView?
    @State private var environments: EnvironmentsView?
    @State private var environmentsUnsupported = false
    @State private var links: LinksView?
    @State private var busy = false
    @State private var error: String?
    @State private var pairing = false
    @State private var revoking: HostView.Device?
    @State private var adding = false
    @State private var removingEnvironment: EnvironmentsView.Environment?
    @State private var streamSlot: String?
    @State private var approval: (slot: String, url: URL)?
    @State private var linking = false
    @State private var removingLink: LinksView.Host?
    @State private var copied: String?

    private var manage: Bool { host?.host.canManageDevices ?? false }
    private var thisDevice: String? { host?.host.currentDeviceId ?? store.connection?.deviceId }

    var body: some View {
        List {
            if let error {
                Section { Text(error).foregroundStyle(theme.destructive) }.listRowBackground(theme.card)
            }
            hostSection
            NavigationLink("Host custom style") { HostCustomStyle() }.listRowBackground(theme.card)
            devicesSection
            workSection
            linksSection
        }
        .phoneListSurface()
        .navigationTitle("Host & devices").navigationBarTitleDisplayMode(.inline)
        .overlay { if host == nil && error == nil { SettingsLoading(label: "Loading host and devices") } }
        .task(id: store.api?.record.deviceId) { await reloadAll() }
        .refreshable { await reloadAll(discover: true) }
        .sheet(isPresented: $pairing) {
            if let host { PairDeviceSheet(endpoint: host.host.endpoint).phoneDrawerSurface() }
        }
        .sheet(isPresented: $adding) {
            AddEnvironmentSheet { label, endpoint in await addEnvironment(label: label, endpoint: endpoint) }.phoneDrawerSurface()
        }
        .sheet(isPresented: $linking) {
            if let links { LinkHostSheet(origin: links.origin) { link in await connectLink(link) }.phoneDrawerSurface() }
        }
        .sheet(item: Binding(get: { streamSlot.map { StreamSlot(id: $0) } }, set: { streamSlot = $0?.id })) { slot in
            LiveUpdatesSheet(name: environments?.environments.first { $0.key == slot.id }?.label ?? "that computer") { credential in
                await mutate { try await $0.post("/api/environments/stream", ["slot": slot.id, "credential": credential]); await loadEnvironments() }
            }.phoneDrawerSurface()
        }
        .confirmationDialog(revokeTitle, isPresented: Binding(get: { revoking != nil }, set: { if !$0 { revoking = nil } }),
                            titleVisibility: .visible, presenting: revoking) { device in
            Button(device.deviceId == thisDevice ? "Unpair this \(TotPlatform.deviceName)" : "Revoke access", role: .destructive) {
                Task { await revoke(device) }
            }
            Button(device.deviceId == thisDevice ? "Keep paired" : "Keep", role: .cancel) {}
        } message: { device in
            Text(device.deviceId == thisDevice
                 ? "This \(TotPlatform.deviceName) will lose access to \(host?.host.name ?? "the host"). You will need a new pairing link to reconnect."
                 : "\(device.deviceLabel) loses access to \(host?.host.name ?? "the host") immediately.")
        }
        .confirmationDialog("Remove \(removingEnvironment?.label ?? "computer") from Tot?", isPresented: Binding(get: { removingEnvironment != nil }, set: { if !$0 { removingEnvironment = nil } }),
                            titleVisibility: .visible, presenting: removingEnvironment) { env in
            Button("Remove", role: .destructive) {
                Task { await mutate { try await $0.post("/api/environments/remove", ["slot": env.key]); await loadEnvironments() } }
            }
        } message: { _ in Text("Its approval is forgotten.") }
        .confirmationDialog("Remove \(removingLink?.label ?? "host")?", isPresented: Binding(get: { removingLink != nil }, set: { if !$0 { removingLink = nil } }),
                            titleVisibility: .visible, presenting: removingLink) { link in
            Button("Remove", role: .destructive) {
                Task { await mutate { links = try await $0.postResult("/api/host-links/remove", ["id": link.id]) } }
            }
        } message: { link in Text("Tot forgets its access to \(link.label). That host and its work are unchanged.") }
    }

    private var revokeTitle: String {
        guard let revoking else { return "" }
        return revoking.deviceId == thisDevice ? "Unpair this \(TotPlatform.deviceName)?" : "Revoke \(revoking.deviceLabel)?"
    }

    // MARK: Sections

    @ViewBuilder private var hostSection: some View {
        if let host {
            Section("Tot host") {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(host.host.name).font(.tot(.body))
                        Text(host.host.endpoint).font(.tot(.footnote)).foregroundStyle(.secondary).textSelection(.enabled)
                    }
                    Spacer()
                    copyButton(host.host.endpoint, kind: "address", label: "Copy host address")
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("Tailscale HTTPS").font(.tot(.body))
                    Text(networkDescription(host)).font(.tot(.footnote)).foregroundStyle(.secondary)
                }
            }.listRowBackground(theme.card)
        }
    }

    @ViewBuilder private var devicesSection: some View {
        if let host {
            let devices = host.devices.filter { $0.revokedAt == nil }
            let remoteReady = host.host.endpoint.hasPrefix("https:")
            Section {
                if !manage {
                    note("Read-only access", "This \(TotPlatform.deviceName) can follow along. To pair or revoke devices, use a device with chat and control.")
                }
                if devices.isEmpty {
                    note("No paired devices", remoteReady ? "Pair your phone or another computer on your tailnet." : "Turn on Tailscale HTTPS, then pair your other devices.")
                }
                ForEach(devices) { device in
                    let mine = device.deviceId == thisDevice
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(device.deviceLabel).font(.tot(.body)).lineLimit(1)
                                if mine { Text("This device").font(.tot(.caption)).padding(.horizontal, 6).padding(.vertical, 2).background(.quaternary, in: Capsule()) }
                            }
                            Text(deviceDescription(device)).font(.tot(.footnote)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if manage {
                            Button(mine ? "Unpair" : "Revoke") { revoking = device }
                                .buttonStyle(.bordered).controlSize(.small).disabled(busy)
                        }
                    }
                }
                if manage {
                    if remoteReady {
                        Button { pairing = true } label: { Label("Pair device", systemImage: "plus") }.disabled(busy)
                    } else {
                        note("Turn on Tailscale HTTPS first", "Pairing links work only over your tailnet. Turn it on from Tot on \(host.host.name).")
                    }
                }
            } header: { Text("Devices") }.listRowBackground(theme.card)
        }
    }

    @ViewBuilder private var workSection: some View {
        if environmentsUnsupported {
            Section("Where work runs") {
                note("Not supported by this host", "Update Tot on the host computer to run work on other computers.")
            }.listRowBackground(theme.card)
        } else if let view = environments {
            let owned = view.projectExecution == "tot"
            let remotes = view.environments.filter { $0.kind == "remote" && $0.historical != true }
            let known = Set(view.environments.map(\.key))
            let pending = view.pending.filter { !known.contains($0.slot) }
            Section {
                if !manage { note("View only", Self.readOnlyWork) }
                if let local = view.local {
                    let env = view.environments.first { $0.kind == "local" }
                    let ready = remotes.contains { $0.enabled && $0.connected && $0.unavailable == nil }
                    PhoneToggle(isOn: Binding(get: { local.enabled }, set: { enabled in
                        Task { await mutate { try await $0.post("/api/environments/local", ["enabled": enabled]); await loadEnvironments() } }
                    })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("This Tot host").font(.tot(.body))
                            let detail = [env.map { plural($0.projectCount, "project") }, env?.version.map { "\(owned ? "Tot backend" : "T3") \($0)" }].compactMap { $0 }.joined(separator: " · ")
                            if !detail.isEmpty { Text(detail).font(.tot(.footnote)).foregroundStyle(.secondary) }
                            if let text = localDescription(enabled: local.enabled, owned: owned, ready: ready) {
                                Text(text).font(.tot(.footnote)).foregroundStyle(.secondary)
                            }
                        }
                    }.disabled(busy || !manage)
                }
                if owned {
                    note("Other computers", "Sending new project work to another computer isn’t supported yet. To follow another computer’s work, link its Tot host below.")
                } else if remotes.isEmpty && pending.isEmpty {
                    note("No other computers", "Add a computer running T3 to send project work there. Chat stays in this one Tot conversation.")
                }
                if !owned {
                    ForEach(pending, id: \.slot) { entry in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(entry.label).font(.tot(.body))
                                    Text("\(hostName(entry.endpoint)) · \(entry.expired ? "Approval expired" : "Needs approval")").font(.tot(.footnote)).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button("Authorize") { Task { await authorize(entry.slot) } }.buttonStyle(.bordered).controlSize(.small).disabled(busy || !manage)
                            }
                            approvalHint(entry.slot, name: entry.label)
                        }
                    }
                }
                ForEach(remotes) { env in environmentRow(env, owned: owned) }
                if !owned && manage {
                    Button { adding = true } label: { Label("Add computer", systemImage: "plus") }.disabled(busy)
                }
            } header: { Text("Where work runs") } footer: {
                Text(owned ? "New project work runs on this Tot host with Tot’s own backend." : "Computers running T3 that Tot can send project work to.")
            }.listRowBackground(theme.card)
        }
    }

    @ViewBuilder private func environmentRow(_ env: EnvironmentsView.Environment, owned: Bool) -> some View {
        let state = owned ? "Existing runs only" : environmentStatus(env)
        let needsApproval = environmentStatus(env) != "Connected" && (!owned || env.workCount > 0)
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(env.label).font(.tot(.body)).lineLimit(1)
                        Text(state).font(.tot(.caption)).padding(.horizontal, 6).padding(.vertical, 2).background(.quaternary, in: Capsule())
                    }
                    let detail: [String?] = [
                        env.endpoint.map(hostName), env.connected ? plural(env.projectCount, "project") : nil, env.version.map { "T3 \($0)" },
                        env.stream?.authenticated == true ? "Live updates on" : nil, env.workCount > 0 ? plural(env.workCount, "saved run") : nil,
                        !owned && !env.enabled ? "Off for new work" : nil,
                    ]
                    Text(detail.compactMap { $0 }.joined(separator: " · ")).font(.tot(.footnote)).foregroundStyle(.secondary)
                }
                Spacer()
                if !owned {
                    PhoneToggle("Run new project work on \(env.label)", isOn: Binding(get: { env.enabled }, set: { enabled in
                        Task { await mutate { try await $0.post("/api/environments/enable", ["slot": env.key, "enabled": enabled]); await loadEnvironments() } }
                    })).labelsHidden().disabled(busy || !manage)
                }
            }
            if !owned, let unavailable = env.unavailable { Text(unavailable).font(.tot(.footnote)).foregroundStyle(theme.destructive) }
            if needsApproval && manage {
                Button(env.authorized ? "Reauthorize" : "Authorize") { Task { await authorize(env.key) } }
                    .buttonStyle(.bordered).controlSize(.small).disabled(busy)
                approvalHint(env.key, name: env.label)
            }
            if !owned, env.authorized, env.connected, let stream = env.stream, !stream.authenticated {
                HStack {
                    Text("Not ready for live updates\(stream.reason.map { ". \($0)" } ?? ".")").font(.tot(.footnote)).foregroundStyle(.secondary)
                    Spacer()
                    if manage { Button("Finish") { streamSlot = env.key }.buttonStyle(.bordered).controlSize(.small).disabled(busy) }
                }
            }
            if manage {
                if env.workCount > 0 {
                    Text("This computer has saved work, so it can’t be removed. Turn it off to stop new work going there.")
                        .font(.tot(.footnote)).foregroundStyle(.secondary)
                } else {
                    Button("Remove…", role: .destructive) { removingEnvironment = env }.font(.tot(.footnote)).disabled(busy)
                }
            }
        }.buttonStyle(.borderless).padding(.vertical, 2)
    }

    @ViewBuilder private func approvalHint(_ slot: String, name: String) -> some View {
        if let approval, approval.slot == slot {
            VStack(alignment: .leading, spacing: 6) {
                Text("Approve in T3 on \(name). If this \(TotPlatform.deviceName) isn’t signed in to it, open the link on a device that is.")
                    .font(.tot(.footnote)).foregroundStyle(.secondary)
                Button(copied == "approval" ? "Copied" : "Copy approval link") { copy(approval.url.absoluteString, kind: "approval") }
                    .buttonStyle(.bordered).controlSize(.small)
            }
        }
    }

    @ViewBuilder private var linksSection: some View {
        if let links {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    ability(true, "See projects, threads and questions", "Read or control access")
                    ability(true, "Answer questions and organize threads", "Control access only")
                    ability(false, "Start new jobs on that host", "Not supported yet")
                }.padding(.vertical, 4)
                if links.hosts.isEmpty {
                    note("No linked hosts", "Link another Tot to see its projects and questions alongside this one.")
                }
                ForEach(links.hosts) { link in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(link.label).font(.tot(.body)).lineLimit(1)
                                Text(!link.available ? "Pair again" : link.control ? "Control" : "Read only")
                                    .font(.tot(.caption)).padding(.horizontal, 6).padding(.vertical, 2).background(.quaternary, in: Capsule())
                            }
                            Text([hostName(link.endpoint), expiry(link.expiresAt)].compactMap { $0 }.joined(separator: " · "))
                                .font(.tot(.footnote)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if manage { Button("Remove…", role: .destructive) { removingLink = link }.buttonStyle(.borderless).disabled(busy) }
                    }
                }
                if manage {
                    Button { linking = true } label: { Label("Link another Tot host", systemImage: "plus") }.disabled(busy)
                } else {
                    Text(Self.readOnlyLinks).font(.tot(.footnote)).foregroundStyle(.secondary)
                }
            } header: { Text("Linked Tot hosts") } footer: {
                Text("Other Tot hosts you can follow and answer from here. Each one runs its own work.")
            }.listRowBackground(theme.card)
        }
    }

    // MARK: Pieces

    private static let readOnlyWork = "Changing worker computers needs a device with chat and control."
    private static let readOnlyLinks = "Linking Tot hosts needs a device with chat and control."

    private func note(_ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.tot(.body))
            Text(detail).font(.tot(.footnote)).foregroundStyle(.secondary)
        }
    }

    private func ability(_ ok: Bool, _ label: String, _ detail: String) -> some View {
        Label {
            VStack(alignment: .leading, spacing: 0) {
                Text(label).font(.tot(.footnote)).foregroundStyle(ok ? .primary : .secondary)
                Text(detail).font(.tot(.caption)).foregroundStyle(.secondary)
            }
        } icon: { Image(systemName: ok ? "checkmark.circle.fill" : "xmark.circle").foregroundStyle(ok ? Color.green : Color.secondary) }
    }

    private func copyButton(_ value: String, kind: String, label: String) -> some View {
        Button { copy(value, kind: kind) } label: { Image(systemName: copied == kind ? "checkmark" : "doc.on.doc") }
            .buttonStyle(.borderless).accessibilityLabel(copied == kind ? "Copied" : label)
    }

    private func copy(_ value: String, kind: String) { Clipboard.copy(value); copied = kind }

    private func networkDescription(_ view: HostView) -> String {
        let name = view.host.name
        if view.host.networkManaged == true { return "Managed by this host’s existing network configuration." }
        if let network = view.host.network {
            if network.enabled { return network.address.map { "On at \($0). Only Tot on \(name) can change it." } ?? "On. Only Tot on \(name) can change it." }
            if let error = network.error { return error }
        }
        return view.host.endpoint.hasPrefix("https:") ? "On. Only Tot on \(name) can change it." : "Off. Turn it on from Tot on \(name)."
    }

    private func deviceDescription(_ device: HostView.Device) -> String {
        if let expires = device.expiresAt, expires <= Date().timeIntervalSince1970 * 1000 { return "Access expired. Pair it again." }
        return (device.scopes.count == 1 ? "Read only" : "Chat and control") + (device.expiresAt == nil ? " · Trusted until revoked" : "")
    }

    private func localDescription(enabled: Bool, owned: Bool, ready: Bool) -> String? {
        if enabled { return owned ? nil : "Turn off to use only the computers below; existing runs stay here." }
        if owned { return "New project work is paused. Turn this back on to start project work; existing runs stay here." }
        return ready ? "Off. New project work runs only on the computers below. Tot Chat and existing runs stay here."
            : "Off. Turn on a connected computer below before starting new project work."
    }

    private func environmentStatus(_ env: EnvironmentsView.Environment) -> String {
        if !env.authorized { return "Needs approval" }
        if let expires = env.expiresAt, expires < Date().timeIntervalSince1970 * 1000 { return "Approval expired" }
        return env.connected ? "Connected" : "Offline"
    }

    private func expiry(_ expiresAt: Double?) -> String? {
        guard let expiresAt else { return nil }
        let now = Date().timeIntervalSince1970 * 1000
        if expiresAt <= now { return "Access expired" }
        let days = Int(((expiresAt - now) / 86_400_000).rounded())
        return days < 1 ? "Access ends today" : "Access ends in \(plural(days, "day"))"
    }

    // MARK: Loading and actions

    private func reloadAll(discover: Bool = false) async {
        error = nil
        guard let api = store.api else { return }
        if host == nil {
            host = await api.cachedSetting("/api/machines")
            environments = await api.cachedSetting("/api/environments")
            links = await api.cachedSetting("/api/host-links")
        }
        do { host = try await api.setting("/api/machines") } catch { self.error = error.localizedDescription }
        if discover && manage { try? await api.post("/api/environments/discover", [:]) }
        await loadEnvironments()
        do { links = try await api.setting("/api/host-links") } catch { self.error = error.localizedDescription }
    }

    private func loadEnvironments() async {
        guard let api = store.api else { return }
        do {
            environments = try await api.setting("/api/environments")
            environmentsUnsupported = false
        } catch TotError.http(404, _) {
            environmentsUnsupported = true
        } catch { self.error = error.localizedDescription }
    }

    /// One change at a time, bound to the host that started it.
    private func mutate(_ change: (BackendClient) async throws -> Void) async {
        guard !busy, manage, let api = store.api else { return }
        busy = true; defer { busy = false }
        do {
            try await change(api)
            if store.api === api { error = nil }
        } catch where store.api === api {
            self.error = error.localizedDescription
        } catch {}
    }

    private func revoke(_ device: HostView.Device) async {
        let mine = device.deviceId == thisDevice
        await mutate { api in
            try await api.post("/api/machines/revoke", ["deviceId": device.deviceId])
            // This pairing's access is gone; return to the pairing screen.
            if mine { store.disconnect() } else { host = try await api.get("/api/machines") }
        }
    }

    private func authorize(_ slot: String) async {
        await mutate { api in
            let result: ApprovalLink = try await api.postResult("/api/environments/connect", ["slot": slot])
            guard let url = URL(string: result.url), url.scheme == "https" || url.scheme == "http" else {
                throw TotError.message("The host returned an invalid approval link.")
            }
            approval = (slot, url)
            copied = nil
            // Only T3’s own approval screen grants access.
            openURL(url)
        }
    }

    private func addEnvironment(label: String, endpoint: String) async -> Bool {
        var added = false
        await mutate { api in
            let result: AddedSlot = try await api.postResult("/api/environments/add", ["endpoint": endpoint, "label": label])
            added = true
            await loadEnvironments()
            let approval: ApprovalLink = try await api.postResult("/api/environments/connect", ["slot": result.slot])
            if let url = URL(string: approval.url) { self.approval = (result.slot, url); openURL(url) }
        }
        return added
    }

    private func connectLink(_ link: String) async -> Bool {
        var linked = false
        await mutate { api in
            links = try await api.postResult("/api/host-links/connect", ["link": link])
            linked = true
        }
        return linked
    }
}

// MARK: - Sheets

private struct PairDeviceSheet: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let endpoint: String
    @State private var label = "My device"
    @State private var access = "control"
    @State private var clientOrigin = ""
    @State private var invitation: Invitation?
    @State private var busy = false
    @State private var error: String?
    @State private var copied = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Device name", text: $label)
                    Picker("Access", selection: $access) {
                        Text("Chat and control").tag("control")
                        Text("Read only").tag("read")
                    }.pickerStyle(.segmented)
                    DisclosureGroup("Pairing a separate web client") {
                        TextField("https://your-tot-client.example", text: $clientOrigin).addressEntry()
                        Text("Leave blank for the Tot app or a browser opening this host.").font(.tot(.footnote)).foregroundStyle(.secondary)
                    }
                }.listRowBackground(theme.card).disabled(busy || invitation != nil)
                if let invitation {
                    Section {
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            let remaining = invitation.expiresAt - context.date.timeIntervalSince1970 * 1000
                            VStack(alignment: .leading, spacing: 12) {
                                if remaining > 0, let image = invitation.qrCode {
                                    Image(decorative: image, scale: 1).interpolation(.none).resizable().scaledToFit()
                                        .frame(maxWidth: 220).padding(12)
                                        .background(.white, in: RoundedRectangle(cornerRadius: 12))
                                        .frame(maxWidth: .infinity)
                                        .accessibilityLabel("Pairing QR code. Scan it with the other device's camera.")
                                }
                                Text(remaining <= 0 ? "This pairing code expired. Create a new one to pair a device."
                                     : "Point a phone’s camera at the code, use Scan QR code in the other device’s Tot app, or share the link. Works once, over Tailscale, with no other approval; expires in \(max(1, Int(ceil(remaining / 60000)))) min.")
                                    .font(.tot(.footnote)).foregroundStyle(.secondary)
                                if remaining > 0 {
                                    HStack {
                                        Button(copied ? "Copied" : "Copy link") { Clipboard.copy(invitation.link); copied = true }
                                        Spacer()
                                        ShareLink(item: invitation.link) { Label("Share", systemImage: "square.and.arrow.up") }
                                    }.buttonStyle(.borderless)
                                }
                            }.padding(.vertical, 4)
                        }
                        Button("New code") { Task { await invite() } }.disabled(busy || label.trimmed.isEmpty)
                    }.listRowBackground(theme.card)
                } else {
                    Section {
                        Button(busy ? "Creating…" : "Create pairing code") { Task { await invite() } }.disabled(busy || label.trimmed.isEmpty)
                    }.listRowBackground(theme.card)
                }
                if let error { Section { Text(error).foregroundStyle(theme.destructive) }.listRowBackground(theme.card) }
            }
            .phoneListSurface().formStyle(.grouped)
            .navigationTitle("Pair device").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(invitation == nil ? "Cancel" : "Done") { dismiss() } }
            }
        }

    }

    /// A replacement code invalidates the previous unused one.
    private func invite() async {
        guard !busy, let api = store.api else { return }
        busy = true; defer { busy = false }
        do {
            if let current = invitation, current.expiresAt > Date().timeIntervalSince1970 * 1000 {
                try await api.post("/api/machines/revoke", ["code": current.code])
            }
            let origin = clientOrigin.trimmed.isEmpty ? endpoint : clientOrigin.trimmed
            let data = try await api.postData("/api/machines/invite", ["origin": origin, "label": label.trimmed, "access": access])
            invitation = try Invitation(data)
            copied = false; error = nil
        } catch { self.error = error.localizedDescription }
    }

    fileprivate static func qrCode(_ text: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)) else { return nil }
        return CIContext().createCGImage(output, from: output.extent)
    }
}

private struct AddEnvironmentSheet: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.dismiss) private var dismiss
    let add: (String, String) async -> Bool
    @State private var label = ""
    @State private var endpoint = ""
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name (My Mac)", text: $label)
                    TextField("https://my-mac.tailnet.ts.net", text: $endpoint).addressEntry()
                } footer: {
                    Text("Use that computer’s T3 HTTPS address, such as its Tailscale name, then approve Tot there.")
                }.listRowBackground(theme.card)
            }
            .phoneListSurface().formStyle(.grouped)
            .navigationTitle("Add computer").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add and authorize") {
                        Task { busy = true; if await add(label.trimmed, endpoint.trimmed) { dismiss() }; busy = false }
                    }.disabled(busy || !endpoint.trimmed.hasPrefix("https://"))
                }
            }
        }
    }
}

private struct LiveUpdatesSheet: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.dismiss) private var dismiss
    let name: String
    let send: (String) async -> Void
    @State private var credential = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    SecureField("Pairing code", text: $credential).secretEntry()
                } footer: {
                    Text("In T3 on \(name), create a connection pairing code that grants only orchestration read, then paste it here. Tot uses it once and doesn’t keep what you type.")
                }.listRowBackground(theme.card)
            }
            .phoneListSurface().formStyle(.grouped)
            .navigationTitle("Live updates").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { credential = ""; dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Connect") {
                        let value = credential
                        credential = ""
                        dismiss()
                        Task { await send(value) }
                    }.disabled(credential.isEmpty)
                }
            }
        }
    }
}

private struct LinkHostSheet: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.dismiss) private var dismiss
    let origin: String
    let connect: (String) async -> Bool
    @State private var link = ""
    @State private var busy = false
    @State private var copied = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack {
                        Text(origin).font(.caption.monospaced()).textSelection(.enabled)
                        Spacer()
                        Button { Clipboard.copy(origin); copied = true } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc") }
                            .buttonStyle(.borderless).accessibilityLabel("Copy this host's address")
                    }
                } header: { Text("1. On the other Tot, create a pairing link for this address") } footer: {
                    Text("There: Settings → Host & devices → Pair device → Pairing a separate web client. Choose Chat and control to answer from here, or Read only to follow.")
                }.listRowBackground(theme.card)
                Section {
                    SecureField("Pairing link", text: $link).secretEntry()
                } header: { Text("2. Paste the pairing link") } footer: { Text("Tot uses it once and stores only the grant.") }
                    .listRowBackground(theme.card)
            }
            .phoneListSurface().formStyle(.grouped)
            .navigationTitle("Link Tot host").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { link = ""; dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Link") {
                        Task { busy = true; if await connect(link) { link = ""; dismiss() }; busy = false }
                    }.disabled(busy || link.isEmpty || link.count > 8192)
                }
            }
        }
    }
}

// MARK: - Host contracts (GET /api/machines, /api/environments, /api/host-links)

private struct HostView: Decodable, Sendable {
    struct Network: Decodable, Sendable {
        let mode: String?
        let enabled: Bool
        let address: String?
        let error: String?
    }
    struct Host: Decodable, Sendable {
        let name: String
        let endpoint: String
        let canManageDevices: Bool
        let currentDeviceId: String?
        let networkManaged: Bool?
        let network: Network?
    }
    struct Device: Decodable, Sendable, Identifiable {
        let deviceId: String
        let deviceLabel: String
        let scopes: [String]
        let expiresAt: Double?
        let revokedAt: Double?
        var id: String { deviceId }
    }
    let host: Host
    let devices: [Device]
}

private struct EnvironmentsView: Decodable, Sendable {
    struct Local: Decodable, Sendable { let enabled: Bool }
    struct Stream: Decodable, Sendable { let authenticated: Bool; let reason: String? }
    struct Environment: Decodable, Sendable, Identifiable {
        let key: String
        let kind: String
        let label: String
        let endpoint: String?
        let version: String?
        let connected: Bool
        let authorized: Bool
        let expiresAt: Double?
        let enabled: Bool
        let projectCount: Int
        let workCount: Int
        let stream: Stream?
        let unavailable: String?
        let historical: Bool?
        var id: String { key }
    }
    struct Pending: Decodable, Sendable { let slot: String; let label: String; let endpoint: String; let expired: Bool }
    let projectExecution: String?
    let local: Local?
    let environments: [Environment]
    let pending: [Pending]
}

private struct LinksView: Decodable, Sendable {
    struct Host: Decodable, Sendable, Identifiable {
        let id: String
        let label: String
        let endpoint: String
        let expiresAt: Double?
        let control: Bool
        let available: Bool
    }
    let origin: String
    let hosts: [Host]
}

private struct ApprovalLink: Decodable, Sendable { let url: String }
private struct AddedSlot: Decodable, Sendable { let slot: String }
private struct StreamSlot: Identifiable { let id: String }

/// The host's invitation, kept verbatim so the link carries exactly what the host issued.
private struct Invitation {
    let code: String
    let expiresAt: Double
    let link: String
    let qrCode: CGImage?

    init(_ data: Data) throws {
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              object["protocol"] as? String == "tot-pairing-v1",
              let code = object["code"] as? String, let expires = object["expiresAt"] as? Double,
              let origin = (object["origin"] as? String).flatMap(URL.init(string:)), origin.scheme == "https" || origin.scheme == "http",
              var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            throw TotError.message("The host returned an invalid pairing code.")
        }
        // Match the desktop link: credentials stay in the fragment, which browsers do not send.
        let json = try JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes])
        let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
        guard let encoded = String(decoding: json, as: UTF8.self).addingPercentEncoding(withAllowedCharacters: unreserved) else {
            throw TotError.message("The host returned an invalid pairing code.")
        }
        components.path = components.path.isEmpty ? "/" : components.path
        components.query = nil
        components.percentEncodedFragment = "tot-pair=" + encoded
        guard let link = components.string else { throw TotError.message("The host returned an invalid pairing code.") }
        self.code = code; self.expiresAt = expires; self.link = link
        qrCode = PairDeviceSheet.qrCode(link)
    }
}

private func plural(_ count: Int, _ word: String) -> String { "\(count) \(word)\(count == 1 ? "" : "s")" }
private func hostName(_ endpoint: String) -> String { URL(string: endpoint)?.host(percentEncoded: false) ?? endpoint }

private extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
