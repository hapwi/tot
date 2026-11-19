import SwiftUI

struct ComposerSettingsView: View {
    var showsDone = true
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var expandedProvider: String?
    @State private var query = ""
    @State private var saving = false
    @State private var pendingBoolean: [String: Bool] = [:]
    @State private var error: String?

    var body: some View {
        Form {
            if let error { Section { Text(error).foregroundStyle(theme.destructive) }.listRowBackground(theme.card) }
            if let reason = store.modelSettingsBlocker { Section { Text(reason).font(.callout).foregroundStyle(.secondary) }.listRowBackground(theme.card) }
            Section("Conversation model") {
                ForEach(store.composerProviders) { provider in
                    let name = provider.displayName ?? provider.id
                    let models = query.isEmpty || name.localizedStandardContains(query) ? provider.models :
                        provider.models.filter { ($0.label ?? $0.id).localizedStandardContains(query) }
                    if !models.isEmpty {
                        DisclosureGroup(isExpanded: Binding(get: { expandedProvider == provider.id || !query.isEmpty },
                                                            set: { expandedProvider = $0 ? provider.id : nil })) {
                            ForEach(models) { model in
                                let selected = provider.id == store.state?.selection?.providerId && model.id == store.state?.selection?.modelId
                                Button { change(provider: provider.id, model: model.id) } label: {
                                    HStack {
                                        Text(model.label ?? model.id).multilineTextAlignment(.leading)
                                        Spacer()
                                        if selected { Image(systemName: "checkmark").accessibilityHidden(true) }
                                    }.foregroundStyle(theme.foreground).frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                                }
                                .accessibilityAddTraits(selected ? .isSelected : [])
                                .disabled(saving || store.modelSettingsBlocker != nil)
                            }
                        } label: {
                            HStack(spacing: 10) {
                                ProviderMark(driver: provider.driverKind ?? provider.id, size: 22)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(name)
                                    if provider.id == store.state?.selection?.providerId {
                                        Text(store.modelLabel).font(.footnote).foregroundStyle(.secondary)
                                    }
                                }
                            }.foregroundStyle(theme.foreground)
                        }
                    }
                }
                if store.composerProviders.isEmpty { Text("No models available from this host.").foregroundStyle(.secondary) }
                else if !query.isEmpty && !store.composerProviders.contains(where: { provider in
                    (provider.displayName ?? provider.id).localizedStandardContains(query) ||
                    provider.models.contains { ($0.label ?? $0.id).localizedStandardContains(query) }
                }) { Text("No matching models").foregroundStyle(.secondary) }
            }.listRowBackground(theme.card)
            if query.isEmpty, let selected = store.state?.selection, let model = store.composerModel,
               !(model.options ?? []).isEmpty || selected.runtimeMode != nil {
                Section("Model settings") {
                    ForEach(model.options ?? []) { option in
                        if option.type == "boolean" {
                            PhoneToggle(option.label, isOn: Binding(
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
                }.listRowBackground(theme.card)
            }
        }.phoneListSurface()
        .searchable(text: $query, prompt: "Search models")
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
