import SwiftUI

struct SettingsView: View {
    @Environment(TotStore.self) private var store
    @State private var browser = BrowserModel()
    @State private var showBrowser = false
    @State private var query = ""

    var body: some View {
        List {
            if query.isEmpty {
                Section {
                    HStack(spacing: 14) {
                        CompanionView().frame(width: 56, height: 56).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(store.nickname).font(.title2.weight(.semibold))
                            Text(store.connection.flatMap { URL(string: $0.endpoint)?.host } ?? store.phase)
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }.padding(.vertical, 4)
                }
            }
            ForEach(groups) { group in
                let rows = group.rows.filter { query.isEmpty || $0.matches(query) }
                if !rows.isEmpty {
                    Section {
                        ForEach(rows, id: \.title) { item in row(item) }
                    } header: {
                        if let title = group.title { Text(title) }
                    }
                }
            }
            if query.isEmpty {
                Section {
                    LabeledContent("Tot for iPhone", value: "\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") (\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""))")
                }.font(.footnote).foregroundStyle(.secondary)
            }
        }
        .listStyle(.insetGrouped)
        .overlay {
            if !query.isEmpty && !groups.flatMap(\.rows).contains(where: { $0.matches(query) }) {
                ContentUnavailableView.search(text: query)
            }
        }
        .fullScreenCover(isPresented: $showBrowser) { BrowserView(model: browser) }
        .searchable(text: $query, prompt: "Search settings")
        .task(id: store.api.map(ObjectIdentifier.init)) { await store.api?.warmProjectFolders() }
        .navigationTitle("Settings").navigationBarTitleDisplayMode(.inline)
        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
    }

    private enum Destination { case limits, appearance, replies, model, notifications, workflows, browser, connection, panel(HostPanel) }
    private struct Item {
        let title, icon, keywords: String
        let destination: Destination
        init(_ title: String, _ icon: String, _ keywords: String, _ destination: Destination) {
            self.title = title
            self.icon = icon
            self.keywords = keywords
            self.destination = destination
        }
        init(_ panel: HostPanel, _ keywords: String) {
            self.init(panel.title, panel.symbol, keywords, .panel(panel))
        }
        func matches(_ query: String) -> Bool {
            let text = title + " " + keywords
            return query.split(separator: " ").allSatisfy { text.localizedStandardContains($0) }
        }
    }
    private struct SettingsGroup: Identifiable { let id: String; var title: String?; let rows: [Item] }
    /// The desktop's order and group names, with this device's own pages beside them.
    private let groups: [SettingsGroup] = [
        .init(id: "personal", rows: [
            .init("Appearance", "paintpalette", "themes palettes light dark mode color motion orb", .appearance),
            .init("Replies & instructions", "bubble.left", "conversation assistant name nickname detailed suggestions progress updates custom", .replies),
            .init("Notifications", "bell", "push alerts", .notifications)]),
        .init(id: "agents", title: "Agents", rows: [
            .init("Model & options", "slider.horizontal.3", "models main conversation worker provider reasoning", .model),
            .init(.providers, "accounts sign in models codex chatgpt openai claude anthropic opencode grok xai pi antigravity gemini google"),
            .init("Usage", "chart.bar", "limits quota reset tokens", .limits),
            .init(.personas, "act as custom agents"),
            .init(.routines, "schedules scheduled tasks automation")]),
        .init(id: "tools", title: "Tools", rows: [
            .init(.apps, "extensions plugins mcp servers integrations"),
            .init(.hapstack, "skills playbooks"),
            .init("Workflows", "arrow.triangle.branch", "shortcuts", .workflows),
            .init("Web browser", "safari", "websites sign in", .browser)]),
        .init(id: "workspace", title: "Workspace", rows: [
            .init(.projects, "repositories folders import")]),
        .init(id: "system", title: "System", rows: [
            .init(.devices, "computers pair device network tailscale"),
            .init("Connection & access", "lock.shield", "pair pairing link permissions disconnect status", .connection),
            .init(.updates, "version release notes")])
    ]

    @ViewBuilder private func row(_ item: Item) -> some View {
        switch item.destination {
        case .browser: Button { showBrowser = true } label: { settingLabel(item) }.accessibilityIdentifier("tot.browser")
        case .limits: NavigationLink { TokenUsageView() } label: { settingLabel(item) }
        case .panel(let panel): NavigationLink { HostPanelView(panel: panel) } label: { settingLabel(item) }
        default:
            NavigationLink {
                switch item.destination {
                case .appearance: NativeThemes()
                case .replies: PreferencesView()
                case .model: ComposerSettingsView(showsDone: false)
                case .notifications: NotificationSettingsView()
                case .workflows: EverydayWorkflowsView()
                case .connection: ConnectionView()
                default: EmptyView()
                }
            } label: { settingLabel(item) }
        }
    }

    private func settingLabel(_ item: Item) -> some View {
        Label {
            Text(item.title).foregroundStyle(.primary)
        } icon: {
            Image(systemName: item.icon).foregroundStyle(.secondary)
        }
    }
}
