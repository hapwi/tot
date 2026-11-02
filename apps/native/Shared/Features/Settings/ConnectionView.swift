import SwiftUI

struct ConnectionView: View {
    @Environment(TotStore.self) private var store
    @State private var link = ""
    @State private var pairing = false
    @State private var error: String?
    @State private var disconnecting = false

    var body: some View {
        Form {
            Section {
                HStack {
                    CompanionView(appearance: store.appearance, accent: store.accent).frame(width: 76, height: 76)
                    VStack(alignment: .leading) {
                        Text("Your head developer").font(.headline)
                        Text("Connect to your existing Tot.").font(.subheadline).foregroundStyle(.secondary)
                    }
                }
            }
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
                        Text(issue.guidance).font(.footnote).foregroundStyle(.secondary)
                    }
                    Button("Retry connection") { store.reconnect() }
                    LabeledContent("Access", value: connection.canChat ? "Chat enabled" : "Read only")
                    DisclosureGroup("Granted permissions") {
                        ForEach(connection.scopes.sorted(), id: \.self) { Text($0).font(.footnote.monospaced()).textSelection(.enabled) }
                    }
                    if let version = store.state?.service?.version { LabeledContent("Backend version", value: version) }
                    LabeledContent("Access expires") {
                        Text(Date(timeIntervalSince1970: connection.expiresAt / 1000), format: .dateTime.month().day().year())
                    }
                    Button("Refresh conversation") { Task { do { try await store.refresh() } catch { self.error = error.localizedDescription } } }
                    Button("Disconnect this \(TotPlatform.deviceName)", role: .destructive) { disconnecting = true }
                        .confirmationDialog("Disconnect from this backend? The server conversation is retained.", isPresented: $disconnecting, titleVisibility: .visible) {
                            Button("Disconnect", role: .destructive) { store.disconnect() }
                        }
                }
            }
            Section(store.connection == nil ? "Connect to your Tot host" : "Pair with a different host") {
                Text("Scan the QR code or paste the pairing link from your Tot host. Each link works once, within five minutes.")
                    .font(.footnote).foregroundStyle(.secondary)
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
                    case .failure(let problem): Text(problem.localizedDescription).font(.footnote).foregroundStyle(.red)
                    }
                }
                Button(pairing ? "Connecting…" : "Connect") { connect() }
                    .disabled(pairing || store.busy || !isLinkValid)
            }
            if let error { Section { Text(error).foregroundStyle(.red) } }
            Section {
                Text("Credentials stay in this device’s Keychain. To revoke access, remove this device on your host.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Connection")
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
