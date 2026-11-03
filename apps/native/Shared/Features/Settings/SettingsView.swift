import SwiftUI

struct SettingsView: View {
    @Environment(TotStore.self) private var store

    var body: some View {
        List {
            Section {
                HStack(spacing: 16) {
                    CompanionView(appearance: store.appearance, accent: store.accent).frame(width: 64, height: 64)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(store.nickname).font(.title2.weight(.semibold))
                        Text("Your head developer").font(.subheadline).foregroundStyle(.secondary)
                    }
                }.padding(.vertical, 6)
            }
            Section("Personalize") {
                preferencesLink("Appearance", symbol: "circle.lefthalf.filled", page: .appearance)
                preferencesLink("Companion", symbol: "sparkles", page: .companion)
            }
            Section("Conversation") {
                preferencesLink("Replies & instructions", symbol: "text.bubble", page: .conversation)
                NavigationLink { ComposerSettingsView(showsDone: false) } label: {
                    Label("Model & options", systemImage: "slider.horizontal.3")
                }
            }
            Section("Everyday work") {
                NavigationLink { RoutinesView() } label: { Label("Routines", systemImage: "calendar.badge.clock") }
                NavigationLink { EverydayWorkflowsView() } label: { Label("Workflows & connections", systemImage: "sparkles") }
            }
            Section("Host & security") {
                NavigationLink { NotificationSettingsView() } label: { Label("Notifications", systemImage: "bell") }
                NavigationLink { ConnectionView() } label: {
                    Label("Connection & access", systemImage: "network")
                }
                LabeledContent("Status", value: store.phase)
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            Section {
                LabeledContent("Tot for iPhone", value: "\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") (\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""))")
                    .font(.footnote).foregroundStyle(.secondary)
                if store.connection?.scopes.contains("settings:write") != true {
                    Text("This device can view settings. Changing host preferences requires settings access.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("Settings").navigationBarTitleDisplayMode(.large)
        .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
    }

    private func preferencesLink(_ title: String, symbol: String, page: PreferencePage) -> some View {
        NavigationLink { PreferencesView(page: page) } label: { Label(title, systemImage: symbol) }
            .disabled(store.connection?.scopes.contains("settings:write") != true)
    }
}
