import SwiftUI

struct ComposerSettingsView: View {
    var showsDone = true
    var worker = false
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
    private var selection: ComposerConfiguration.Selection? {
        worker ? store.state?.preferences.workerModel : store.state?.selection
    }
    private var selectedModel: ComposerConfiguration.Model? {
        store.composerProviders.first { $0.id == selection?.providerId }?.models.first { $0.id == selection?.modelId }
    }
    private var blocker: String? { worker ? store.workerSettingsBlocker : store.modelSettingsBlocker }
    private var favorites: [ComposerConfiguration.Selection] { store.state?.preferences.favoriteModels ?? [] }
    private var blocked: Bool { saving || blocker != nil }
    private var connectedProviders: [ComposerConfiguration.Provider] {
        ComposerConfiguration.connectedProviders(store.composerProviders, access: store.state?.coordinator?.providerAccess)
            .filter { !worker || $0.canRunChildTask != false }
    }

    var body: some View {
        Form {
            Section("Selected model") {
                if let selection = selection {
                    let provider = store.composerProviders.first { $0.id == selection.providerId }
                    HStack(spacing: 12) {
                        ProviderMark(driver: provider?.driverKind ?? selection.providerId, size: 24)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(selectedModel?.label ?? selection.modelTitle ?? selection.modelId).font(.tot(.body, weight: .medium))
                            Text(provider?.displayName ?? selection.providerId).font(.tot(.footnote)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(theme.foreground).accessibilityHidden(true)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("tot.models.selected")
                } else {
                    Text(worker ? "Follow Tot" : "No model selected").foregroundStyle(.secondary)
                }
            }.listRowBackground(theme.card)
            if worker, selection != nil {
                Button("Follow Tot") {
                    saving = true
                    Task {
                        defer { saving = false }
                        do { try await store.saveWorkerModel(nil); error = nil }
                        catch { self.error = error.localizedDescription }
                    }
                }.disabled(blocked)
            }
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
                if !favorites.isEmpty {
                    Section("Favorites") {
                        ForEach(connectedProviders) { provider in
                            ForEach(provider.models.filter { isFavorite(provider.id, $0.id) }) { model in
                                modelRow(model, provider: provider.id)
                            }
                        }
                    }.listRowBackground(theme.card)
                }
                providers
            } else {
                searchResults
            }
            if search.isEmpty, let selected = selection, let model = selectedModel,
               !(model.options ?? []).isEmpty || selected.runtimeMode != nil {
                Section("Model settings") {
                    ForEach(model.options ?? []) { option in
                        if option.type == "boolean" {
                            PhoneToggle(option.label, isOn: Binding(
                                get: { pendingBoolean[option.id] ?? ((selection?.options?[option.id] ?? option.currentValue) == .flag(true)) },
                                set: { value in change(provider: selected.providerId, model: selected.modelId, option: (option.id, .flag(value))) }
                            )).disabled(saving || blocker != nil)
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
        .navigationTitle(worker ? "Worker model" : "Model & options").inlineNavigationTitle()
        .toolbar { if showsDone { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } } }
        .navigationDestination(item: $providerRoute) { route in providerModels(route) }
    }

    @ViewBuilder
    private var notices: some View {
        if let error { Section { Text(error).foregroundStyle(theme.destructive) }.listRowBackground(theme.card) }
        if let reason = blocker {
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
        let selected = provider == selection?.providerId && model.id == selection?.modelId
        let starred = isFavorite(provider, model.id)
        return HStack(spacing: 8) {
            Button { change(provider: provider, model: model.id) } label: {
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
            Button {
                var rows = favorites.filter { $0.providerId != provider || $0.modelId != model.id }
                    .map { ["providerId": $0.providerId, "modelId": $0.modelId] }
                if !starred { rows.append(["providerId": provider, "modelId": model.id]) }
                saving = true
                Task {
                    defer { saving = false }
                    do { try await store.preferences(["favoriteModels": rows]); error = nil }
                    catch { self.error = error.localizedDescription }
                }
            } label: {
                Image(systemName: starred ? "star.fill" : "star").frame(width: 44, height: 44)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(starred ? "Remove from favorites" : "Add to favorites")
            .disabled(saving || store.connection?.fullControl != true || store.phase != "Connected")
        }
    }

    private func isFavorite(_ provider: String, _ model: String) -> Bool {
        favorites.contains { $0.providerId == provider && $0.modelId == model }
    }

    private func valueLabel(_ option: ComposerConfiguration.Option) -> String {
        let value = selection?.options?[option.id] ?? option.currentValue
        if case .some(.text(let id)) = value, let choice = option.options?.first(where: { $0.id == id }) { return choice.label }
        return value?.label ?? "Default"
    }
    private func change(provider: String, model: String, option: (String, ComposerConfiguration.Value)? = nil) {
        saving = true
        if let (id, value) = option, case .flag(let enabled) = value { pendingBoolean[id] = enabled }
        Task {
            defer { saving = false; if let (id, _) = option { pendingBoolean[id] = nil } }
            do {
                try await store.selectModel(providerID: provider, modelID: model, worker: worker, option: option)
                error = nil
                if option == nil { searchFocused = false; providerRoute = nil; query = "" }
            }
            catch { self.error = error.localizedDescription }
        }
    }
}
