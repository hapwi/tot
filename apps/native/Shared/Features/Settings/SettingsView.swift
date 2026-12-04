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
                }.listRowBackground(theme.activityWell)
            }
            ForEach(groups, id: \.title) { group in
                let rows = group.rows.filter { query.isEmpty || ($0.title + " " + $0.keywords).localizedStandardContains(query) }
                if !rows.isEmpty {
                    Section(group.title) {
                        ForEach(rows, id: \.title) { item in row(item) }
                    }.listRowBackground(theme.activityWell)
                }
            }
            if query.isEmpty {
                Section {
                    LabeledContent("Tot for iPhone", value: "\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") (\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""))")
                }.font(.footnote).foregroundStyle(.secondary).listRowBackground(theme.activityWell)
            }
        }.phoneListSurface()
        .overlay {
            if !query.isEmpty && !groups.flatMap(\.rows).contains(where: { ($0.title + " " + $0.keywords).localizedStandardContains(query) }) {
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
        let title, keywords: String
        let icon: TotIcon
        let destination: Destination
        init(_ title: String, _ icon: TotIcon, _ keywords: String, _ destination: Destination) {
            self.title = title; self.icon = icon; self.keywords = keywords; self.destination = destination
        }
        init(_ panel: HostPanel, _ keywords: String = "") {
            let icon: TotIcon = switch panel {
            case .projects: .folder
            case .routines: .routine
            case .personas: .personas
            case .hapstack: .layers
            case .providers: .provider
            case .apps: .plug
            case .devices: .devices
            case .updates: .updates
            case .themes: .palette
            }
            self.init(panel.title, icon, keywords, .panel(panel))
        }
    }
    private struct SettingsGroup { let title: String; let rows: [Item] }
    private let groups: [SettingsGroup] = [
        .init(title: "Chat", rows: [.init("Provider limits", .usage, "usage quota reset", .limits),
            .init("Appearance", .palette, "themes palettes light dark color motion", .appearance),
            .init("Replies & instructions", .chat, "name suggestions progress", .replies),
            .init("Model & options", .tuning, "provider reasoning", .model),
            .init("Notifications", .notifications, "push alerts", .notifications)]),
        .init(title: "Projects & automation", rows: [.init(.projects, "repositories import"), .init(.personas, "act as"), .init(.routines, "schedules"), .init(.hapstack)]),
        .init(title: "Integrations", rows: [.init(.providers), .init(.apps), .init("Workflows", .workflow, "", .workflows)]),
        .init(title: "System", rows: [.init("Web browser", .globe, "", .browser), .init(.devices), .init(.updates),
            .init("Connection & access", .shield, "pair pairing permissions", .connection)])
    ]

    @ViewBuilder private func row(_ item: Item) -> some View {
        switch item.destination {
        case .browser: Button { showBrowser = true } label: { settingLabel(item) }.accessibilityIdentifier("tot.browser")
        case .limits: NavigationLink { UsageLimitsView() } label: { settingLabel(item) }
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
            Text(item.title)
        } icon: {
            item.icon.image(18)
                .foregroundStyle(theme.foreground)
                .frame(width: 29, height: 29)
                .background(theme.muted, in: .rect(cornerRadius: 7))
        }
        .padding(.vertical, 2)
    }

}
