import SwiftUI

struct NativeThemes: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @State private var saving = false
    @State private var error: String?
    @State private var removing = false

    private let palettes = [
        ("tot-bot", "Tot Bot"), ("t3-code", "T3 Code"), ("t3-chat", "T3 Chat"),
        ("grove", "Grove"), ("ocean", "Ocean"), ("ember", "Ember"), ("iris", "Iris")
    ]
    private var prefs: BackendState.Preferences? { store.state?.preferences }
    private var editable: Bool { store.connection?.scopes.contains("settings:write") == true && !saving }

    var body: some View {
        Form {
            Section("Appearance") {
                Picker("Mode", selection: setting("theme", prefs?.theme ?? "system")) {
                    Text("System").tag("system"); Text("Light").tag("light"); Text("Dark").tag("dark")
                }
                palette("Light theme", key: "lightPalette", value: prefs?.lightPalette)
                palette("Dark theme", key: "darkPalette", value: prefs?.darkPalette)
                Toggle("Animate the orb", isOn: setting("motion", prefs?.motion ?? true))
            }.listRowBackground(theme.card).disabled(!editable)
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
        .confirmationDialog("Remove the host’s custom style?", isPresented: $removing) {
            Button("Remove custom style", role: .destructive) { changeStyle("reset") }
        }
    }

    private func palette(_ title: String, key: String, value: String?) -> some View {
        Picker(title, selection: setting(key, value ?? prefs?.palette ?? "tot-bot")) {
            ForEach(palettes, id: \.0) { pair in Text(pair.1).tag(pair.0) }
        }
    }

    private func setting<T>(_ key: String, _ value: T) -> Binding<T> {
        Binding(get: { value }, set: { next in
            update { try await store.preferences([key: next]) }
        })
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
