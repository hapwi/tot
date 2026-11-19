import SwiftUI

struct HostPanelView: View {
    @Environment(\.conversationTheme) private var theme
    let panel: HostPanel
    var taskID: String? = nil

    var body: some View {
        Group {
            switch panel {
            case .projects: NativeProjects()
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
