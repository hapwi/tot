import SwiftUI

/// The companion and conversation preferences the backend stores. Saving posts a partial update to
/// `/api/preferences`, which keeps every other saved preference.
enum PreferencePage: String {
    case appearance = "Appearance"
    case companion = "Companion"
    case conversation = "Conversation"
}

struct PreferencesView: View {
    let page: PreferencePage
    @Environment(TotStore.self) private var store
    @State private var nickname = ""
    @State private var theme = "system"
    @State private var appearance = CompanionAppearance.pebble
    @State private var color = "blue"
    @State private var motion = true
    @State private var detailedReplies = false
    @State private var progressUpdates = true
    @State private var instructions = ""
    @State private var saving = false
    @State private var notice: String?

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
                    Picker("Accent", selection: $color) {
                        ForEach(CompanionAccent.all) { Text($0.label).tag($0.id) }
                    }
                }
            case .companion:
                Section {
                    HStack {
                        Spacer()
                        CompanionView(appearance: appearance, accent: store.accent, motion: motion).frame(width: 110, height: 110)
                        Spacer()
                    }.accessibilityHidden(true)
                    TextField("Name", text: $nickname)
                        .accessibilityLabel("Companion name")
                    Picker("Appearance", selection: $appearance) {
                        ForEach(CompanionAppearance.allCases) { Text($0.label).tag($0) }
                    }
                    Toggle("Motion", isOn: $motion)
                } footer: {
                    Text("Motion also follows your iPhone’s Reduce Motion setting.")
                }
            case .conversation:
                Section("Replies") {
                    Toggle("Detailed replies", isOn: $detailedReplies)
                    Toggle("Progress updates", isOn: $progressUpdates)
                }
                Section {
                    TextField("Standing guidance for Tot", text: $instructions, axis: .vertical).lineLimit(5...14)
                        .accessibilityLabel("Custom instructions")
                    Text("\(instructions.count) of 6,000 characters").font(.tot(.caption)).foregroundStyle(.secondary)
                } header: { Text("Custom instructions") }
            }
            Section {
                Text("Changes apply to your Tot host when you save.").font(.tot(.footnote)).foregroundStyle(.secondary)
                if let notice { Text(notice).font(.tot(.footnote)).accessibilityIdentifier("tot.settings-notice") }
            }
        }
        .navigationTitle(page.rawValue).inlineNavigationTitle()
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(saving ? "Saving…" : "Save") { save() }.disabled(saving || !valid)
            }
        }
        .onAppear(perform: load)
    }

    private func load() {
        let saved = store.state?.preferences
        nickname = store.nickname; theme = store.theme; color = store.accent.id; appearance = store.appearance
        motion = saved?.motion ?? true
        detailedReplies = saved?.detailedReplies ?? false
        progressUpdates = saved?.progressUpdates ?? true
        instructions = saved?.customInstructions ?? ""
    }

    private func save() {
        saving = true
        Task {
            defer { saving = false }
            do {
                let values: [String: Any]
                switch page {
                case .appearance: values = ["theme": theme, "color": color]
                case .companion: values = ["motion": motion, "nickname": nickname, "appearance": appearance.rawValue]
                case .conversation: values = ["detailedReplies": detailedReplies, "progressUpdates": progressUpdates, "customInstructions": instructions]
                }
                try await store.preferences(values)
                notice = "Preferences saved."
            } catch { notice = error.localizedDescription }
        }
    }
}
