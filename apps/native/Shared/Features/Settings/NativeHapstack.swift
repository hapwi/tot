import SwiftUI

struct NativeHapstack: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @State private var filter = ""
    @State private var busy = false
    @State private var error: String?
    private var info: BackendState.Hapstack? { store.state?.hapstack }
    private var editable: Bool { store.connection?.scopes.contains("settings:write") == true && !busy }

    var body: some View {
        List {
            Section {
                PhoneToggle("Use Hapstack", isOn: Binding(get: { store.state?.preferences.hapstack ?? true }, set: { next in
                    perform { try await store.preferences(["hapstack": next]) }
                })).disabled(!editable)
                if let version = info?.version { LabeledContent("Version", value: version) }
                if let usage = info?.usage { LabeledContent("Workers supplied", value: String(usage.workerCount)) }
                if let update = info?.update {
                    LabeledContent("Update status", value: status(update.status))
                    if let date = update.lastChecked.flatMap(NativeTimestampParser.parse) {
                        LabeledContent("Last checked") { Text(date, style: .relative) }
                    }
                    if let problem = update.error { Text(problem).foregroundStyle(theme.destructive) }
                    Button("Check for updates") {
                        perform {
                            guard let api = store.api else { throw TotError.message("Reconnect to check for updates.") }
                            try await api.post("/api/hapstack/check", [:])
                            try await store.refresh()
                        }
                    }.disabled(!editable || update.status == "checking")
                }
            }.listRowBackground(theme.card)
            if let error { Text(error).foregroundStyle(theme.destructive).listRowBackground(theme.card) }
            ForEach(["skills", "playbooks", "principles"], id: \.self) { group in
                let items = (info?.contents?[group] ?? []).filter {
                    filter.isEmpty || ($0.title + " " + $0.description).localizedStandardContains(filter)
                }
                if !items.isEmpty {
                    Section(group.capitalized) {
                        ForEach(items, id: \.name) { item in
                            DisclosureGroup(item.title) {
                                Text(item.description).font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                    }.listRowBackground(theme.card)
                }
            }
        }
        .phoneListSurface().searchable(text: $filter, prompt: "Search Hapstack")
    }

    private func status(_ value: String) -> String {
        switch value {
        case "checking": "Checking"
        case "up_to_date": "Up to date"
        case "check_failed": "Check failed"
        case "incompatible": "A newer version needs a host update"
        default: "Not checked yet"
        }
    }

    private func perform(_ action: @escaping @MainActor () async throws -> Void) {
        guard editable else { return }
        error = nil; busy = true
        Task {
            defer { busy = false }
            do { try await action() } catch { self.error = error.localizedDescription }
        }
    }
}
