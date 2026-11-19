import SwiftUI

enum PhoneAppearance {
    static let mode = "iPhone.appearance.mode"
    static let light = "iPhone.appearance.lightPalette"
    static let dark = "iPhone.appearance.darkPalette"
    static let motion = "iPhone.appearance.motion"
}

struct NativeThemes: View {
    @Environment(\.conversationTheme) private var theme
    @AppStorage(PhoneAppearance.mode) private var mode = "system"
    @AppStorage(PhoneAppearance.light) private var light = "tot-bot"
    @AppStorage(PhoneAppearance.dark) private var dark = "tot-bot"
    @AppStorage(PhoneAppearance.motion) private var motion = true
    private let palettes = [
        ("tot-bot", "Tot Bot"), ("t3-code", "T3 Code"), ("t3-chat", "T3 Chat")
    ]

    var body: some View {
        Form {
            Section {
                Picker("Mode", selection: $mode) {
                    Text("System").tag("system")
                    Text("Light").tag("light")
                    Text("Dark").tag("dark")
                }
                palette("Light theme", $light)
                palette("Dark theme", $dark)
            } footer: { Text("These settings apply to this iPhone.") }
            .listRowBackground(theme.card)
            Section {
                PhoneToggle("Animate the orb", isOn: $motion)
            } footer: { Text("Motion follows your system’s Reduce Motion setting.") }
            .listRowBackground(theme.card)
        }
        .phoneListSurface()
        .onAppear {
            if !palettes.contains(where: { $0.0 == light }) { light = "tot-bot" }
            if !palettes.contains(where: { $0.0 == dark }) { dark = "tot-bot" }
        }
        .navigationTitle("Appearance").inlineNavigationTitle()
    }

    private func palette(_ title: String, _ selection: Binding<String>) -> some View {
        Picker(title, selection: selection) {
            ForEach(palettes, id: \.0) { pair in Text(pair.1).tag(pair.0) }
        }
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
