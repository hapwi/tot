import SwiftUI

struct SettingsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @State private var browser = BrowserModel()
    @State private var showBrowser = false
    @State private var query = ""

    var body: some View {
        List {
            if query.isEmpty {
                Section {
                    HStack(spacing: 14) {
                        CompanionView().frame(width: 50, height: 50)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(store.nickname).font(.tot(.title2, weight: .medium))
                            Text(store.connection.flatMap { URL(string: $0.endpoint)?.host } ?? store.phase)
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }.padding(.vertical, 4)
                }.listRowBackground(theme.card)
            }
            Section("Chat") {
                if matches("Provider limits") || matches("Usage") {
                    NavigationLink { UsageLimitsView() } label: { Label("Provider limits", image: "LimitsChart") }
                }
                link("Appearance", "circle.lefthalf.filled") { PreferencesView(page: .appearance) }
                panel(.themes)
                link("Replies & instructions", "text.bubble") { PreferencesView(page: .conversation) }
                link("Model & options", "slider.horizontal.3") { ComposerSettingsView(showsDone: false) }
                link("Notifications", "bell") { NotificationSettingsView() }
            }.listRowBackground(theme.card)
            Section("Projects & automation") {
                panel(.projects)
                panel(.personas)
                panel(.routines)
                panel(.hapstack)
            }.listRowBackground(theme.card)
            Section("Integrations") {
                panel(.providers)
                panel(.apps)
                link("Workflows & saved prompts", "bookmark") { EverydayWorkflowsView() }
            }.listRowBackground(theme.card)
            Section("System") {
                if matches("Web browser") {
                    Button { showBrowser = true } label: { Label("Web browser", systemImage: "globe") }
                        .accessibilityIdentifier("tot.browser")
                }
                panel(.devices)
                panel(.updates)
                link("Connection & access", "lock.shield") { ConnectionView() }
            }.listRowBackground(theme.card)
            if query.isEmpty {
                Section {
                    LabeledContent("Tot for iPhone", value: "\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") (\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""))")
                }.font(.footnote).foregroundStyle(.secondary).listRowBackground(theme.card)
            }
        }.phoneListSurface()
        .fullScreenCover(isPresented: $showBrowser) { BrowserView(model: browser) }
        .searchable(text: $query, prompt: "Search settings")
        .navigationTitle("Settings").navigationBarTitleDisplayMode(.large)
        .navigationDestination(for: HostPanel.self) { HostPanelView(panel: $0) }
        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
    }

    private func matches(_ title: String) -> Bool {
        query.isEmpty || title.localizedStandardContains(query)
    }

    @ViewBuilder private func panel(_ page: HostPanel) -> some View {
        if matches(page.title) {
            NavigationLink(value: page) { Label(page.title, systemImage: page.symbol) }
        }
    }

    @ViewBuilder private func link<Destination: View>(_ title: String, _ icon: String,
                                                       @ViewBuilder destination: () -> Destination) -> some View {
        if matches(title) { NavigationLink(destination: destination) { Label(title, systemImage: icon) } }
    }
}
