import SwiftUI

struct ComposerSettingsView: View {
    var showsDone = true
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false
    @State private var pendingBoolean: [String: Bool] = [:]
    @State private var error: String?

    var body: some View {
        Form {
            if let error { Section { Text(error).foregroundStyle(.red) } }
            if let reason = store.modelSettingsBlocker { Section { Text(reason).foregroundStyle(.secondary) } }
            Section("Model") {
                Text(store.modelLabel).font(.tot(.headline))
                ForEach(store.composerProviders) { provider in
                    Menu(provider.displayName ?? provider.id) {
                        ForEach(provider.models) { model in
                            Button(model.label ?? model.id) { change(provider: provider.id, model: model.id) }
                        }
                    }.disabled(saving || store.modelSettingsBlocker != nil)
                }
                if store.composerProviders.isEmpty { Text("The host has not advertised a model catalog.").foregroundStyle(.secondary) }
            }.listRowBackground(theme.card)
            if let selected = store.state?.selection, let model = store.composerModel {
                Section("Model settings") {
                    ForEach(model.options ?? []) { option in
                        if option.type == "boolean" {
                            Toggle(option.label, isOn: Binding(
                                get: { pendingBoolean[option.id] ?? ((store.state?.selection?.options?[option.id] ?? option.currentValue) == .flag(true)) },
                                set: { value in change(provider: selected.providerId, model: selected.modelId, option: (option.id, .flag(value))) }
                            )).disabled(saving || store.modelSettingsBlocker != nil)
                        } else {
                            Menu {
                                ForEach(option.options ?? []) { choice in
                                    Button(choice.label) { change(provider: selected.providerId, model: selected.modelId, option: (option.id, .text(choice.id))) }
                                }
                            } label: {
                                HStack {
                                    Text(option.label)
                                    Spacer()
                                    Text(valueLabel(option)).foregroundStyle(.secondary)
                                }
                            }.disabled(saving || store.modelSettingsBlocker != nil)
                        }
                    }
                    if let access = selected.runtimeMode { LabeledContent("Execution access", value: access) }
                    Text("Changes use the host’s advertised settings and apply to new requests. Execution permissions stay under the host’s existing approval policy.")
                        .font(.tot(.footnote)).foregroundStyle(.secondary)
                }.listRowBackground(theme.card)
            }
        }.phoneListSurface()
        .navigationTitle("Model & options").inlineNavigationTitle()
        .toolbar { if showsDone { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } } }
    }

    private func valueLabel(_ option: ComposerConfiguration.Option) -> String {
        let value = store.state?.selection?.options?[option.id] ?? option.currentValue
        if case .some(.text(let id)) = value, let choice = option.options?.first(where: { $0.id == id }) { return choice.label }
        return value?.label ?? "Default"
    }
    private func change(provider: String, model: String, option: (String, ComposerConfiguration.Value)? = nil) {
        saving = true
        if let (id, value) = option, case .flag(let enabled) = value { pendingBoolean[id] = enabled }
        Task {
            defer { saving = false; if let (id, _) = option { pendingBoolean[id] = nil } }
            do { try await store.selectModel(providerID: provider, modelID: model, option: option); error = nil }
            catch { self.error = error.localizedDescription }
        }
    }
}
