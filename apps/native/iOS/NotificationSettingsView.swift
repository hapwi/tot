import ActivityKit
import SwiftUI
import UIKit

struct NotificationSettingsView: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @AppStorage("Tot.liveProjectWork") private var liveWork = true
    private var notifications: NativeNotifications { .shared }

    var body: some View {
        Form {
            Section {
                PhoneToggle(isOn: Binding(get: { notifications.pendingEnabled ?? notifications.enabled }, set: { on in
                    Task { await notifications.setEnabled(on, store: store) }
                })) {
                    Label("Allow alerts from this host", systemImage: "bell.badge")
                }
                .disabled(!notifications.hostReady || notifications.updating || notifications.savingCategories || store.phase != "Connected" || store.restoredSnapshot)
            } footer: {
                Text(notifications.message)
            }.listRowBackground(theme.card)

            Section {
                choice("attention", "Questions and approvals", "questionmark.bubble")
                choice("projects", "Project work", "folder")
                choice("routines", "Routine results", "calendar.badge.clock")
                choice("replies", "Chat replies", "bubble.left.and.bubble.right")
            } header: {
                Text("Notify me about")
            } footer: {
                if notifications.hostReady && notifications.categories == nil {
                    Text("Update your Tot host to choose individual alerts.")
                }
            }
            .listRowBackground(theme.card)
            .disabled(!notifications.enabled || notifications.categories == nil || notifications.updating || store.phase != "Connected" || store.restoredSnapshot)

            Section {
                PhoneToggle(isOn: $liveWork) {
                    Label("Project Live Activities", systemImage: "livephoto")
                }
            } footer: {
                if ActivityAuthorizationInfo().areActivitiesEnabled {
                    Text("Show running project work on the Lock Screen and in the Dynamic Island.")
                } else if liveWork {
                    Text("Allow Live Activities in iPhone Settings → Apps → Tot.")
                }
            }.listRowBackground(theme.card)

            Section {
                if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                    Link(destination: url) {
                        Label("iPhone notification settings", systemImage: "gear")
                    }
                }
            }.listRowBackground(theme.card)
        }
        .phoneListSurface()
        .navigationTitle("Notifications")
        .task { await notifications.synchronize(store: store, active: true) }
    }

    private func choice(_ id: String, _ title: String, _ symbol: String) -> some View {
        PhoneToggle(isOn: Binding(get: { notifications.categories?.contains(id) ?? true }, set: { on in
            Task { await notifications.setCategory(id, on: on, store: store) }
        })) { Label(title, systemImage: symbol) }
    }
}
