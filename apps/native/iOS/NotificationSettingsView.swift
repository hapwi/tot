import SwiftUI
import UIKit

struct NotificationSettingsView: View {
    @Environment(TotStore.self) private var store
    private var notifications: NativeNotifications { .shared }
    var body: some View {
        Form {
            Section {
                Text(notifications.message).foregroundStyle(.secondary)
                Button(notifications.enabled ? "Disable notifications" : "Enable notifications") {
                    Task {
                        let key = "Tot.notifications.\(store.connection?.instanceId ?? "")"
                        if notifications.enabled {
                            await notifications.disable(store: store)
                            if !notifications.enabled { UserDefaults.standard.set(false, forKey: key) }
                        } else {
                            UserDefaults.standard.set(true, forKey: key)
                            await notifications.enable(store: store)
                        }
                    }
                }.disabled(store.phase != "Connected" || store.restoredSnapshot)
                Button("Open iPhone notification settings") {
                    if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
                }
            } footer: {
                Text("Alerts contain a brief status. Open Tot to securely load the result or answer a decision. Notifications never approve actions.")
            }
        }.navigationTitle("Notifications")
            .task { await notifications.synchronize(store: store, active: true) }
    }
}
