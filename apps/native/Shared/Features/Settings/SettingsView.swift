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
            ForEach(groups, id: \.title) { group in
                let rows = group.rows.filter { query.isEmpty || ($0.title + " " + $0.keywords).localizedStandardContains(query) }
                if !rows.isEmpty {
                    Section(group.title) {
                        ForEach(rows, id: \.title) { item in row(item) }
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
        let icon: String
        let tint: Color
        let destination: Destination
        init(_ title: String, _ icon: String, _ tint: Color, _ keywords: String, _ destination: Destination) {
            self.title = title
            self.icon = icon
            self.tint = tint
            self.keywords = keywords
            self.destination = destination
        }
        init(_ panel: HostPanel, _ keywords: String = "") {
            let tint: Color = switch panel {
            case .projects, .devices: .blue
            case .routines: .orange
            case .personas, .themes: .purple
            case .hapstack, .updates: .gray
            case .providers: .indigo
            case .apps: .green
            }
            self.init(panel.title, panel.symbol, tint, keywords, .panel(panel))
        }
    }
    private struct SettingsGroup { let title: String; let rows: [Item] }
    private let groups: [SettingsGroup] = [
        .init(title: "Chat", rows: [.init("Provider limits", "chart.bar.fill", .green, "usage quota reset", .limits),
            .init("Appearance", "paintpalette.fill", .purple, "themes palettes light dark color motion", .appearance),
            .init("Replies & instructions", "bubble.left.fill", .blue, "name suggestions progress", .replies),
            .init("Model & options", "slider.horizontal.3", .indigo, "provider reasoning", .model),
            .init("Notifications", "bell.fill", .red, "push alerts", .notifications)]),
        .init(title: "Projects & automation", rows: [.init(.projects, "repositories import"), .init(.personas, "act as"), .init(.routines, "schedules"), .init(.hapstack)]),
        .init(title: "Integrations", rows: [.init(.providers), .init(.apps), .init("Workflows", "arrow.triangle.branch", .teal, "", .workflows)]),
        .init(title: "System", rows: [.init("Web browser", "safari.fill", .blue, "", .browser), .init(.devices), .init(.updates),
            .init("Connection & access", "lock.shield.fill", .gray, "pair pairing permissions", .connection)])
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
            Text(item.title).foregroundStyle(.primary)
        } icon: {
            Image(systemName: item.icon)
                .font(.body.weight(.medium))
                .foregroundStyle(.white)
                .frame(width: 30, height: 30)
                .background(item.tint.gradient, in: .rect(cornerRadius: 8))
        }
        .padding(.vertical, 2)
    }

}
