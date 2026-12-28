import SwiftUI

struct ConnectionView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @State private var link = ""
    @State private var pairing = false
    @State private var error: String?
    @State private var disconnecting = false

    var body: some View {
        Form {
            Section {
                HStack {
                    CompanionView().frame(width: 76, height: 76)
                    VStack(alignment: .leading) {
                        Text("Your head developer").font(.tot(.headline))
                        Text("Connect to your existing Tot.").font(.tot(.subheadline)).foregroundStyle(.secondary)
                    }
                }
            }.listRowBackground(theme.card)
            if let connection = store.connection {
                Section("Connected backend") {
                    LabeledContent("Address") { Text(connection.endpoint).textSelection(.enabled).accessibilityIdentifier("tot.connection.endpoint") }
                    LabeledContent("Host instance") {
                        Text(connection.instanceId).font(.caption.monospaced()).textSelection(.enabled)
                            .accessibilityIdentifier("tot.connection.instance")
                    }
                    LabeledContent("Status", value: store.restoredSnapshot ? "Saved conversation · reconnecting" : store.phase)
                    if let synced = store.lastSynced {
                        LabeledContent("Last synchronized") { Text(synced, style: .relative) }
                    }
                    if let issue = store.connectionIssue {
                        Text(issue.guidance).font(.tot(.footnote)).foregroundStyle(.secondary)
                    }
                    LabeledContent("Access", value: connection.canChat ? "Chat enabled" : "Read only")
                    DisclosureGroup("Granted permissions") {
                        ForEach(connection.scopes.sorted(), id: \.self) { scope in
                            Text(["read": "View conversations", "chat:write": "Send messages", "settings:write": "Change settings",
                                  "agents:operate": "Manage workers", "approvals:answer": "Answer requests", "t3:connect": "Connect environments",
                                  "work:manage": "Manage tasks"][scope] ?? scope)
                        }
                    }
                    if let version = store.state?.service?.version { LabeledContent("Backend version", value: version) }
                }.listRowBackground(theme.card)
                Section {
                    Button("Retry connection") { store.reconnect() }
                    Button("Refresh conversation") { Task { do { try await store.refresh() } catch { self.error = error.localizedDescription } } }
                    Button("Disconnect this \(TotPlatform.deviceName)", role: .destructive) { disconnecting = true }
                        .confirmationDialog("Disconnect from this backend? The server conversation is retained.", isPresented: $disconnecting, titleVisibility: .visible) {
                            Button("Disconnect", role: .destructive) { store.disconnect() }
                        }
                }.listRowBackground(theme.card)
            }
            Section(store.connection == nil ? "Connect to your Tot host" : "Pair with a different host") {
                Text("Scan the QR code or paste the pairing link from your Tot host. Each link works once, within five minutes.")
                    .font(.tot(.footnote)).foregroundStyle(.secondary)
                #if os(iOS)
                ScanPairingCodeButton(disabled: pairing || store.busy) { scanned in
                    link = scanned
                    connect()
                }
                #endif
                SecureField("Pairing link", text: $link).secretEntry()
                if let preview = linkPreview {
                    switch preview {
                    case .success(let invitation): LabeledContent("Host") { Text(invitation.host).textSelection(.enabled) }
                    case .failure(let problem): Text(problem.localizedDescription).font(.tot(.footnote)).foregroundStyle(.red)
                    }
                }
                Button(pairing ? "Connecting…" : "Connect") { connect() }
                    .disabled(pairing || store.busy || !isLinkValid)
            }.listRowBackground(theme.card)
            if let error { Section { Text(error).foregroundStyle(theme.destructive) }.listRowBackground(theme.card) }
            Section {
                Text("Credentials stay in this device’s Keychain. To revoke access, remove this device on your host.")
                    .font(.tot(.footnote)).foregroundStyle(.secondary)
            }.listRowBackground(theme.card)
        }.phoneListSurface()
        .formStyle(.grouped)
        .navigationTitle("Connection & access")
    }

    /// Checks the pasted link as it changes, so the host and any problem show before connecting.
    private var linkPreview: Result<PairingInvitation, TotError>? { PairingLink.preview(link) }

    private var isLinkValid: Bool {
        if case .some(.success) = linkPreview { true } else { false }
    }

    private func connect() {
        pairing = true
        error = nil
        Task {
            defer { pairing = false }
            do {
                try await store.pair(link: link)
                link = ""
            } catch { self.error = error.localizedDescription }
        }
    }
}

extension PairingLink {
    /// Checks a pasted link without redeeming it. `nil` while the text is empty.
    static func preview(_ text: String) -> Result<PairingInvitation, TotError>? {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        do { return .success(try parse(text)) }
        catch let problem as TotError { return .failure(problem) }
        catch { return .failure(.message("That is not a valid pairing link.")) }
    }
}
