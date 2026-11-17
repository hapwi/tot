import SwiftUI

/// Shared first-run experience: Tot identity and one secure pairing-link field.
struct OnboardingView: View {
    @Environment(TotStore.self) private var store
    @State private var link = ""
    @State private var pairing = false
    @State private var error: String?
    @FocusState private var fieldFocused: Bool

    private var preview: Result<PairingInvitation, TotError>? { PairingLink.preview(link) }

    private var invitation: PairingInvitation? {
        if case .success(let invitation) = preview { invitation } else { nil }
    }

    private var problem: String? {
        if let error { return error }
        if case .failure(let problem) = preview { return problem.localizedDescription }
        return nil
    }

    var body: some View {
        ScrollView {
        VStack(spacing: 0) {
            Spacer(minLength: 24)
            VStack(spacing: 28) {
                identity
                VStack(alignment: .leading, spacing: 10) {
                    field
                    status
                }
                connectButton
            }
            .frame(maxWidth: 380)
            Spacer(minLength: 24)
            Label("Stored securely in your Keychain", systemImage: "lock.fill")
                .font(.tot(.caption))
                .foregroundStyle(.tertiary)
                .padding(.bottom, 20)
        }
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background {
            backdrop.contentShape(Rectangle()).onTapGesture { fieldFocused = false }
        }
        #if os(macOS)
        .toolbar(removing: .title)
        .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        #endif

        .onChange(of: link) { error = nil }
    }

    private var identity: some View {
        VStack(spacing: 14) {
            CompanionView(appearance: store.appearance, accent: store.accent, working: pairing)
                .frame(width: 112, height: 112)
                .accessibilityHidden(true)
            VStack(spacing: 6) {
                Text(store.connection == nil ? "Welcome to Tot" : "Reconnect to Tot")
                    .font(.tot(.largeTitle, weight: .medium))
                Text(store.connection == nil ? "Scan or paste a pairing link from your Tot host to connect." : "Scan or paste a new pairing link from your Tot host. Your conversation stays on that host.")
                    .font(.tot(.title3))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var field: some View {
        HStack(spacing: 8) {
            Image(systemName: "link")
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            SecureField("Pairing link", text: $link)
                .textFieldStyle(.plain)
                .secretEntry()
                .accessibilityIdentifier("tot.pairing-link")
                .focused($fieldFocused)
                .onSubmit(connect)
                .disabled(pairing)
            if link.isEmpty {
                #if os(iOS)
                ScanPairingCodeButton(compact: true, disabled: pairing) { scanned in
                    link = scanned
                    connect()
                }
                .buttonStyle(.plain)
                .foregroundStyle(store.tintColor)
                #endif
                PasteButton(payloadType: String.self) { strings in
                    Task { @MainActor in
                        if let pasted = strings.first { link = pasted }
                    }
                }
                .labelStyle(.iconOnly)
                .accessibilityIdentifier("tot.paste")
                .buttonBorderShape(.capsule)
                .controlSize(.small)
            } else {
                Button("Clear", systemImage: "xmark.circle.fill") { link = "" }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.plain)
                    .foregroundStyle(.tertiary)
                    .disabled(pairing)
            }
        }
        .font(.tot(.body))
        .padding(.horizontal, 12)
        .frame(minHeight: 48)
        .background(.background.secondary, in: .rect(cornerRadius: 10))
        .overlay {
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(fieldBorder, lineWidth: 1)
        }
        .animation(.default, value: link.isEmpty)
    }

    private var fieldBorder: Color {
        if problem != nil { return .red.opacity(0.7) }
        if fieldFocused { return store.tintColor.opacity(0.8) }
        return .primary.opacity(0.12)
    }

    private var status: some View {
        Group {
            if let problem {
                Label(problem, systemImage: "exclamationmark.circle.fill")
                    .foregroundStyle(.red)
            } else if let invitation {
                Label {
                    Text("Ready to connect to **\(invitation.host)**")
                } icon: {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                }
                .foregroundStyle(.secondary)
            } else {
                Label("Each link works once, within five minutes.", systemImage: "clock")
                    .foregroundStyle(.tertiary)
            }
        }
        .font(.tot(.callout))
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, minHeight: 20, alignment: .leading)
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
    }

    private var connectButton: some View {
        Button(action: connect) {
            HStack(spacing: 8) {
                if pairing { ProgressView().controlSize(.small) }
                Text(pairing ? "Connecting…" : "Connect")
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glassProminent)
        .controlSize(.extraLarge)
        .keyboardShortcut(.defaultAction)
        .accessibilityIdentifier("tot.connect")
        .disabled(pairing || store.busy || invitation == nil)
    }

    private var backdrop: some View {
        ZStack {
            Rectangle().fill(.background)
            RadialGradient(colors: [store.tintColor.opacity(0.16), .clear],
                           center: .init(x: 0.5, y: 0.3), startRadius: 0, endRadius: 420)
        }
        .ignoresSafeArea()
    }

    private func connect() {
        guard invitation != nil, !pairing, !store.busy else { return }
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
