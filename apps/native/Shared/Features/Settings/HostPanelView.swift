import SwiftUI

struct HostPanelView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    let panel: HostPanel
    var taskID: String? = nil

    var body: some View {
        Group {
            switch panel {
            case .projects: NativeProjects().id(store.api.map(ObjectIdentifier.init))
            case .routines: NativeRoutines()
            case .personas: NativePersonas()
            case .providers: NativeProviders()
            case .apps: NativeApps()
            case .devices: NativeDevices()
            case .updates: NativeHostUpdates()
            case .themes: NativeThemes()
            case .hapstack: NativeHapstack()
            case .review:
                if let taskID { NativeTaskReview(taskID: taskID) }
            }
        }
        .background { theme.background.ignoresSafeArea() }
        .navigationTitle(panel.title).inlineNavigationTitle()
        .preference(key: FullHeightDetail.self, value: true)
    }
}

/// A fast local read should never flash a spinner. A genuinely slow first read still has feedback.
struct SettingsLoading: View {
    let label: String
    @State private var waiting = false

    var body: some View {
        Color.clear.frame(height: 24)
            .overlay { if waiting { ProgressView().accessibilityLabel(label) } }
            .task {
                do { try await Task.sleep(for: .milliseconds(300)); waiting = true }
                catch { }
            }
    }
}
