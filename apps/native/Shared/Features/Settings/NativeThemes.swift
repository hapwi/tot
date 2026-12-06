import SwiftUI

enum PhoneAppearance {
    static let mode = "iPhone.appearance.mode"
    static let light = "iPhone.appearance.lightPalette"
    static let dark = "iPhone.appearance.darkPalette"
    static let motion = "iPhone.appearance.motion"
    @MainActor static let storage: UserDefaults? = {
        #if DEBUG
        if ProcessInfo.processInfo.environment["TOT_UI_APPEARANCE_SYNC_FIXTURE"] == "1" {
            return UserDefaults(suiteName: "Tot.appearance-fixture.\(UUID())")
        }
        #endif
        return nil
    }()

    static func host(_ preferences: BackendState.Preferences?) -> (mode: String, light: String, dark: String) {
        (preferences?.theme ?? "system",
         ConversationTheme.supportedPalette(preferences?.lightPalette ?? preferences?.palette),
         ConversationTheme.supportedPalette(preferences?.darkPalette ?? preferences?.palette))
    }
}

struct NativeThemes: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @AppStorage(PhoneAppearance.mode, store: PhoneAppearance.storage) private var mode = "host"
    @AppStorage(PhoneAppearance.light, store: PhoneAppearance.storage) private var light = "host"
    @AppStorage(PhoneAppearance.dark, store: PhoneAppearance.storage) private var dark = "host"
    @AppStorage(PhoneAppearance.motion) private var motion = true
    private enum Target: Hashable { case host, phone }
    private enum Setting: String { case mode = "theme", light = "lightPalette", dark = "darkPalette" }
    @State private var target: Target?
    @State private var saving = false
    @State private var error: String?

    private var hasOverride: Bool { [mode, light, dark].contains { $0 != "host" } }
    private var local: Bool { (target ?? (hasOverride ? .phone : .host)) == .phone }
    private var canWrite: Bool { store.connection?.scopes.contains("settings:write") == true }
    private var host: (mode: String, light: String, dark: String) { PhoneAppearance.host(store.state?.preferences) }

    var body: some View {
        Form {
            Section {
                Picker("Where changes apply", selection: Binding(get: { local ? .phone : .host }, set: selectTarget)) {
                    Text("Host & synced").tag(Target.host)
                    Text("This iPhone only").tag(Target.phone)
                }
                .accessibilityIdentifier("tot.appearance.target")
            } footer: {
                Text(local ? "Changes stay on this iPhone." : canWrite ? "Changes sync across your paired devices." : "Following the host. This iPhone doesn’t have permission to change shared settings.")
            }
            .listRowBackground(theme.card)
            .disabled(saving)
            Section {
                Picker("Mode", selection: choice(.mode, host.mode, $mode)) {
                    if local { Text("Follow host").tag("host") }
                    Text("System").tag("system")
                    Text("Light").tag("light")
                    Text("Dark").tag("dark")
                }
                .accessibilityIdentifier("tot.appearance.mode")
                palette("Light theme", choice(.light, host.light, $light)).accessibilityIdentifier("tot.appearance.light")
                palette("Dark theme", choice(.dark, host.dark, $dark)).accessibilityIdentifier("tot.appearance.dark")
            }
            .listRowBackground(theme.card)
            .disabled(saving || (!local && !canWrite))
            if let error { Text(error).foregroundStyle(theme.destructive).listRowBackground(theme.card) }
            Section {
                PhoneToggle("Animate the orb", isOn: $motion)
            } footer: { Text("Motion follows your system’s Reduce Motion setting.") }
            .listRowBackground(theme.card)
        }
        .phoneListSurface()
        .navigationTitle("Appearance").inlineNavigationTitle()
    }

    private func palette(_ title: String, _ selection: Binding<String>) -> some View {
        Picker(title, selection: selection) {
            if local { Text("Follow host").tag("host") }
            ForEach(ConversationTheme.choices, id: \.id) { choice in Text(choice.label).tag(choice.id) }
        }
    }

    private func selectTarget(_ next: Target) {
        target = next
        error = nil
        if next == .host {
            mode = "host"
            light = "host"
            dark = "host"
        }
    }

    private func choice(_ setting: Setting, _ current: String, _ localValue: Binding<String>) -> Binding<String> {
        Binding(get: { local ? localValue.wrappedValue : current }, set: { value in
            if local { localValue.wrappedValue = value; return }
            guard canWrite, !saving, value != current else { return }
            saving = true
            error = nil
            Task {
                defer { saving = false }
                do { try await store.preferences([setting.rawValue: value]) }
                catch { self.error = error.localizedDescription }
            }
        })
    }
}

struct HostCustomStyle: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @State private var saving = false
    @State private var error: String?
    @State private var removing = false

    private var prefs: BackendState.Preferences? { store.state?.preferences }
    private var editable: Bool { store.connection?.scopes.contains("settings:write") == true && !saving }

    var body: some View {
        Form {
            Section {
                let active = prefs?.themeCss?.isEmpty == false
                Text(active ? "Custom style is on" : "No custom style")
                if prefs?.themeCssCanUndo ?? active {
                    Button("Undo last change") { changeStyle("undo") }.disabled(!editable)
                }
                if active {
                    Button("Remove custom style", role: .destructive) { removing = true }.disabled(!editable)
                }
            } header: { Text("Custom style") } footer: {
                Text("Describe a change with /customize in chat. Custom CSS applies to the host’s web surfaces.")
            }.listRowBackground(theme.card)
            if let error { Text(error).foregroundStyle(theme.destructive).listRowBackground(theme.card) }
        }
        .phoneListSurface()
        .navigationTitle("Host custom style").inlineNavigationTitle()
        .confirmationDialog("Remove the host’s custom style?", isPresented: $removing) {
            Button("Remove custom style", role: .destructive) { changeStyle("reset") }
        }
    }

    private func changeStyle(_ action: String) {
        update {
            guard let api = store.api else { throw TotError.message("Reconnect to change this style.") }
            try await api.post("/api/ui-theme", ["action": action])
            try await store.refresh()
        }
    }

    private func update(_ action: @escaping @MainActor () async throws -> Void) {
        guard editable else { return }
        saving = true; error = nil
        Task {
            defer { saving = false }
            do { try await action() } catch { self.error = error.localizedDescription }
        }
    }
}
