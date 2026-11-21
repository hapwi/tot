import SwiftUI

struct ComposerSettingsView: View {
    var showsDone = true
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var providerRoute: ProviderRoute?
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    @State private var saving = false
    @State private var pendingBoolean: [String: Bool] = [:]
    @State private var error: String?

    private struct ProviderRoute: Hashable { let id: String }
    private var search: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var blocked: Bool { saving || store.modelSettingsBlocker != nil }
    private var connectedProviders: [ComposerConfiguration.Provider] {
        ComposerConfiguration.connectedProviders(store.composerProviders, access: store.state?.coordinator?.providerAccess)
    }

    var body: some View {
        Form {
            Section("Selected model") {
                if let selection = store.state?.selection {
                    let provider = store.composerProviders.first { $0.id == selection.providerId }
                    HStack(spacing: 12) {
                        ProviderMark(driver: store.selectedDriver ?? selection.providerId, size: 24)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(store.modelLabel).font(.tot(.body, weight: .medium))
                            Text(provider?.displayName ?? selection.providerId).font(.tot(.footnote)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(theme.foreground).accessibilityHidden(true)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("tot.models.selected")
                } else {
                    Text("No model selected").foregroundStyle(.secondary)
                }
            }.listRowBackground(theme.card)
            notices
            if !connectedProviders.isEmpty {
                Section {
                    HStack(spacing: 12) {
                        Button { searchFocused = true } label: {
                            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHidden(true)
                        TextField("Search models", text: $query)
                            .focused($searchFocused)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityIdentifier("tot.models.search")
                    }
                }.listRowBackground(theme.card)
            }
            if search.isEmpty {
                providers
            } else {
                searchResults
            }
            if search.isEmpty, let selected = store.state?.selection, let model = store.composerModel,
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
                                    Button {
                                        change(provider: selected.providerId, model: selected.modelId, option: (option.id, .text(choice.id)))
                                    } label: {
                                        if (selected.options?[option.id] ?? option.currentValue) == .text(choice.id) {
                                            Label(choice.label, systemImage: "checkmark")
                                        } else { Text(choice.label) }
                                    }
                                }
                            } label: {
                                HStack(spacing: 8) {
                                    Text(option.label)
                                    Spacer(minLength: 12)
                                    Text(valueLabel(option))
                                    Image(systemName: "chevron.up.chevron.down")
                                        .font(.footnote.weight(.semibold)).accessibilityHidden(true)
                                }
                                .foregroundStyle(theme.foreground)
                                .frame(maxWidth: .infinity, minHeight: 36)
                                .contentShape(.rect)
                            }
                            .accessibilityLabel(Text(option.label))
                            .accessibilityValue(Text(valueLabel(option)))
                            .disabled(blocked)
                        }
                    }
                    if let access = selected.runtimeMode { LabeledContent("Execution access", value: access) }
                }.listRowBackground(theme.card)
            }
        }
        .phoneListSurface()
        .scrollDismissesKeyboard(.immediately)
        .navigationTitle("Model & options").inlineNavigationTitle()
        .toolbar { if showsDone { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } } }
        .navigationDestination(item: $providerRoute) { route in providerModels(route) }
    }

    @ViewBuilder
    private var notices: some View {
        if let error { Section { Text(error).foregroundStyle(theme.destructive) }.listRowBackground(theme.card) }
        if let reason = store.modelSettingsBlocker {
            Section { Text(reason).font(.callout).foregroundStyle(.secondary) }.listRowBackground(theme.card)
        }
    }

    private var providers: some View {
        Section("Providers") {
            if connectedProviders.isEmpty {
                Text("No connected providers have models available.").foregroundStyle(.secondary)
            }
            ForEach(connectedProviders) { provider in
                Button {
                    searchFocused = false
                    providerRoute = ProviderRoute(id: provider.id)
                } label: {
                    HStack(spacing: 12) {
                        ProviderMark(driver: provider.driverKind ?? provider.id, size: 22)
                        Text(provider.displayName ?? provider.id)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.semibold)).foregroundStyle(.secondary).accessibilityHidden(true)
                    }
                    .foregroundStyle(theme.foreground)
                    .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("tot.models.provider." + provider.id)
            }
        }.listRowBackground(theme.card)
    }

    @ViewBuilder
    private var searchResults: some View {
        let matches = connectedProviders.compactMap { provider in
            let name = provider.displayName ?? provider.id
            let models = name.localizedStandardContains(search) ? provider.models :
                provider.models.filter { ($0.label ?? $0.id).localizedStandardContains(search) }
            return models.isEmpty ? nil : (provider: provider, name: name, models: models)
        }
        if matches.isEmpty {
            Section { Text("No matching models").foregroundStyle(.secondary) }.listRowBackground(theme.card)
        }
        ForEach(matches, id: \.provider.id) { match in
            Section(match.name) {
                ForEach(match.models) { model in modelRow(model, provider: match.provider.id) }
            }.listRowBackground(theme.card)
        }
    }

    private func providerModels(_ route: ProviderRoute) -> some View {
        let provider = connectedProviders.first { $0.id == route.id }
        return Form {
            notices
            Section("Models") {
                if let provider, !provider.models.isEmpty {
                    ForEach(provider.models) { model in modelRow(model, provider: route.id) }
                } else {
                    Text("No models available for this provider.").foregroundStyle(.secondary)
                }
            }.listRowBackground(theme.card)
        }
        .phoneListSurface()
        .navigationTitle(provider?.displayName ?? route.id).inlineNavigationTitle()
    }

    private func modelRow(_ model: ComposerConfiguration.Model, provider: String) -> some View {
        let selected = provider == store.state?.selection?.providerId && model.id == store.state?.selection?.modelId
        return Button { change(provider: provider, model: model.id) } label: {
            HStack {
                Text(model.label ?? model.id).multilineTextAlignment(.leading)
                Spacer()
                if selected { Image(systemName: "checkmark").accessibilityHidden(true) }
            }
            .foregroundStyle(theme.foreground)
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .disabled(blocked)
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
            do {
                try await store.selectModel(providerID: provider, modelID: model, option: option)
                error = nil
                if option == nil { searchFocused = false; providerRoute = nil; query = "" }
            }
            catch { self.error = error.localizedDescription }
        }
    }
}
