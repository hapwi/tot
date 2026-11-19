import SwiftUI

/// The companion and conversation preferences the backend stores. Saving posts a partial update to
/// `/api/preferences`, which keeps every other saved preference.
enum PreferencePage: String {
    case appearance = "Appearance"
    case conversation = "Conversation"
}

struct PreferencesView: View {
    let page: PreferencePage
    @Environment(\.conversationTheme) private var palette
    @Environment(TotStore.self) private var store
    @State private var nickname = ""
    @State private var theme = "system"
    @State private var color = "blue"
    @State private var motion = true
    @State private var detailedReplies = false
    @State private var promptSuggestions = true
    @State private var progressUpdates = true
    @State private var instructions = ""
    @State private var saving = false
    @State private var notice: String?

    private enum Values: Equatable {
        case appearance(String, String, Bool)
        case conversation(String, Bool, Bool, Bool, String)
    }
    @State private var baseline: Values?
    private var values: Values {
        switch page {
        case .appearance: .appearance(theme, color, motion)
        case .conversation: .conversation(nickname, detailedReplies, promptSuggestions, progressUpdates, instructions)
        }
    }

    private var valid: Bool {
        let name = nickname.trimmingCharacters(in: .whitespacesAndNewlines)
        return !name.isEmpty && name.count <= 32 && instructions.count <= 6000
    }

    var body: some View {
        Form {
            switch page {
            case .appearance:
                Section("Display") {
                    Picker("Theme", selection: $theme) {
                        Text("System").tag("system"); Text("Light").tag("light"); Text("Dark").tag("dark")
                    }
                    Picker("Host accent", selection: $color) {
                        ForEach(CompanionAccent.all) { Text($0.label).tag($0.id) }
                    }
                }.listRowBackground(palette.card)
                Section {
                    Toggle("Motion", isOn: $motion)
                } footer: {
                    Text("Motion follows your system’s Reduce Motion setting.")
                }.listRowBackground(palette.card)
            case .conversation:
                Section { TextField("Assistant name", text: $nickname) }.listRowBackground(palette.card)
                Section("Replies") {
                    Toggle("Detailed replies", isOn: $detailedReplies)
                    Toggle("Suggest my next message", isOn: $promptSuggestions)
                    Toggle("Progress updates", isOn: $progressUpdates)
                }.listRowBackground(palette.card)
                Section {
                    TextField("Standing guidance for Tot", text: $instructions, axis: .vertical).lineLimit(5...14)
                        .accessibilityLabel("Custom instructions")
                    Text("\(instructions.count) of 6,000 characters").font(.tot(.caption)).foregroundStyle(.secondary)
                } header: { Text("Custom instructions") }.listRowBackground(palette.card)
            }
            Section {
                Text(store.connection?.scopes.contains("settings:write") == true ? "Changes apply to your Tot host when you save." : "This device has read-only access to host settings.").font(.tot(.footnote)).foregroundStyle(.secondary)
                if let notice { Text(notice).font(.tot(.footnote)).accessibilityIdentifier("tot.settings-notice") }
            }.listRowBackground(palette.card)
        }.phoneListSurface()
        .navigationTitle(page.rawValue).inlineNavigationTitle()
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(saving ? "Saving…" : "Save") { save() }.disabled(saving || baseline == values || !valid || store.connection?.scopes.contains("settings:write") != true)
            }
        }
        .disabled(saving)
        .onChange(of: values) { notice = nil }
        .onAppear(perform: load)
    }

    private func load() {
        let saved = store.state?.preferences
        nickname = store.nickname; theme = store.theme; color = store.accent.id
        motion = saved?.motion ?? true
        detailedReplies = saved?.detailedReplies ?? false
        promptSuggestions = saved?.promptSuggestions ?? true
        progressUpdates = saved?.progressUpdates ?? true
        instructions = saved?.customInstructions ?? ""
        baseline = values
    }

    private func save() {
        saving = true
        Task {
            defer { saving = false }
            do {
                let values: [String: Any]
                switch page {
                case .appearance: values = ["theme": theme, "color": color, "motion": motion]
                case .conversation: values = ["nickname": nickname, "detailedReplies": detailedReplies, "progressUpdates": progressUpdates, "promptSuggestions": promptSuggestions, "customInstructions": instructions]
                }
                try await store.preferences(values)
                baseline = self.values
                notice = "Preferences saved."
            } catch { notice = error.localizedDescription }
        }
    }
}
