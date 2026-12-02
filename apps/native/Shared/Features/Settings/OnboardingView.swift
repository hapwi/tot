import SwiftUI

struct OnboardingView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(TotStore.self) private var store
    @State private var link = ""
    @State private var submission: Submission = .idle
    @FocusState private var fieldFocused: Bool

    private enum Submission {
        case idle
        case connecting
        case failed(String)
    }

    private var connecting: Bool {
        if case .connecting = submission { true } else { false }
    }

    private var preview: Result<PairingInvitation, TotError>? { PairingLink.preview(link) }

    private var invitation: PairingInvitation? {
        if case .success(let invitation) = preview { invitation } else { nil }
    }

    private var problem: String? {
        if case .failed(let message) = submission { return message }
        if case .failure(let problem) = preview { return problem.localizedDescription }
        return nil
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 32) {
                identity
                VStack(spacing: 16) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Pairing link")
                            .font(.tot(.subheadline, weight: .medium))
                            .accessibilityHidden(true)
                        field
                        status
                    }
                    connectButton
                    alternateMethods
                }
            }
            .frame(maxWidth: 400)
            .padding(.horizontal, 24)
            .padding(.vertical, 32)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .scrollDismissesKeyboard(.interactively)
        .background { theme.background.ignoresSafeArea() }
        .onChange(of: link) {
            if case .failed = submission { submission = .idle }
        }
    }

    private var identity: some View {
        VStack(spacing: 18) {
            CompanionView(working: connecting)
                .frame(width: 96, height: 96)
            VStack(spacing: 10) {
                Text(store.connection == nil ? "Connect to Tot" : "Reconnect to Tot")
                    .font(.tot(.largeTitle, weight: .medium))
                    .accessibilityAddTraits(.isHeader)
                Text("On your Tot host, open **Settings → Host & devices → Pair device**.")
                    .font(.tot(.body))
                    .foregroundStyle(theme.mutedForeground)
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity)
    }

    private var field: some View {
        HStack(spacing: 10) {
            Image(systemName: "link")
                .foregroundStyle(theme.mutedForeground)
                .accessibilityHidden(true)
            SecureField("Pairing link", text: $link, prompt: Text("Enter a pairing link").foregroundStyle(theme.mutedForeground))
                .textFieldStyle(.plain)
                .secretEntry()
                .accessibilityIdentifier("tot.pairing-link")
                .focused($fieldFocused)
                .submitLabel(.go)
                .onSubmit { connect(using: link) }
                .disabled(connecting)
            if !link.isEmpty {
                Button("Clear pairing link", systemImage: "xmark.circle.fill") { link = "" }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.plain)
                    .foregroundStyle(theme.mutedForeground)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                    .disabled(connecting)
            }
        }
        .font(.tot(.body))
        .padding(.horizontal, 12)
        .frame(minHeight: 54)
        .background(theme.card, in: .rect(cornerRadius: 12))
        .overlay {
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(fieldBorder, lineWidth: fieldFocused ? 2 : 1)
                .allowsHitTesting(false)
        }
    }

    private var fieldBorder: Color {
        if problem != nil { return theme.destructive }
        if fieldFocused { return theme.foreground }
        return theme.border
    }

    private var status: some View {
        Group {
            if let problem {
                Label(problem, systemImage: "exclamationmark.circle.fill")
                    .foregroundStyle(theme.destructive)
            } else if let invitation {
                Label {
                    Text("Ready to connect to **\(invitation.host)**")
                } icon: {
                    Image(systemName: "checkmark.circle")
                }
                .foregroundStyle(theme.mutedForeground)
            } else {
                Text("A link works once and expires after five minutes.")
                    .foregroundStyle(theme.mutedForeground)
            }
        }
        .font(.tot(.footnote))
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, minHeight: 20, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("tot.pairing-status")
    }

    private var connectButton: some View {
        Button(action: { connect(using: link) }) {
            HStack(spacing: 8) {
                if connecting { ProgressView().controlSize(.small).accessibilityHidden(true) }
                Text(connecting ? "Connecting…" : "Connect")
            }
            .font(.tot(.body, weight: .medium))
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glassProminent)
        .tint(theme.foreground)
        .foregroundStyle(theme.background)
        .controlSize(.large)
        .keyboardShortcut(.defaultAction)
        .accessibilityIdentifier("tot.connect")
        .disabled(connecting || store.busy || invitation == nil)
    }

    private var alternateMethods: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 8))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            ScanPairingCodeButton(disabled: connecting || store.busy) { scanned in
                link = scanned
                connect(using: scanned)
            }
            .buttonStyle(.glass)
            .controlSize(.large)
            PasteButton(payloadType: String.self) { strings in
                Task { @MainActor in
                    guard let pasted = strings.first else { return }
                    link = pasted
                    fieldFocused = false
                    if case .failure(let issue) = PairingLink.preview(pasted) {
                        AccessibilityNotification.Announcement(issue.localizedDescription).post()
                    }
                }
            }
            .labelStyle(.titleAndIcon)
            .buttonBorderShape(.capsule)
            .tint(theme.foreground)
            .controlSize(.large)
            .accessibilityIdentifier("tot.paste")
            .disabled(connecting || store.busy)
        }
        .frame(maxWidth: .infinity)
    }

    private func connect(using candidate: String) {
        guard !connecting, !store.busy else { return }
        switch PairingLink.preview(candidate) {
        case .success: break
        case .failure(let issue):
            AccessibilityNotification.Announcement(issue.localizedDescription).post()
            return
        case nil:
            return
        }
        submission = .connecting
        fieldFocused = false
        Task {
            do {
                try await store.pair(link: candidate)
                link = ""
                submission = .idle
            } catch {
                let message = error.localizedDescription
                submission = .failed(message)
                AccessibilityNotification.Announcement(message).post()
            }
        }
    }
}
