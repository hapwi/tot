import SwiftUI
import UserNotifications
import UIKit

@MainActor @Observable
final class NativeNotifications {
    static let shared = NativeNotifications()
    private(set) var token: String?
    private(set) var enabled = false
    private(set) var message = "Enable alerts when work finishes or needs your input."
    private(set) var route: Route?
    private var heartbeat: Task<Void, Never>?

    struct Route: Identifiable, Equatable {
        let instanceId: String
        let environmentId: String
        let threadId: String
        let workId: String?
        let requestKey: String?
        let kind: String
        var id: String { instanceId + environmentId + threadId + kind }
    }
    private struct Status: Decodable, Sendable {
        struct Delivery: Decodable, Sendable { let state: String; let statusCode: Int? }
        let configured: Bool
        let environment: String?
        let topic: String?
        let subscribed: Bool
        let lastDelivery: Delivery?
    }

    func received(token: Data) { self.token = token.map { String(format: "%02x", $0) }.joined() }
    func failed(_ error: Error) { message = "Apple registration failed. \(error.localizedDescription)" }
    func opened(_ values: [AnyHashable: Any]) {
        guard let value = values["tot"] as? [String: Any], let instance = value["instanceId"] as? String,
              let environment = value["environmentId"] as? String, let thread = value["threadId"] as? String,
              let kind = value["kind"] as? String else { return }
        route = Route(instanceId: instance, environmentId: environment, threadId: thread,
                      workId: value["workId"] as? String, requestKey: value["requestKey"] as? String, kind: kind)
    }
    func clearRoute() { route = nil }

    func enable(store: TotStore) async {
        do {
            let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
            guard granted else { message = "Notifications are off in iPhone Settings → Tot → Notifications."; return }
            UIApplication.shared.registerForRemoteNotifications()
            await synchronize(store: store, active: true)
        } catch { message = error.localizedDescription }
    }

    func disable(store: TotStore) async {
        guard let api = store.api else { return }
        do {
            try await api.post("/api/push/native", ["enabled": false])
            UIApplication.shared.unregisterForRemoteNotifications()
            token = nil; enabled = false
            message = "Notifications are off for this host."
        } catch { message = "Could not disable notifications on the host. \(error.localizedDescription)" }
    }

    func lifecycle(active: Bool, store: TotStore) {
        heartbeat?.cancel(); heartbeat = nil
        guard active else {
            if let api = store.api { Task { try? await api.post("/api/push/native/focus", ["focused": false]) } }
            return
        }
        heartbeat = Task { [weak self, weak store] in
            while !Task.isCancelled, let self, let store {
                await self.synchronize(store: store, active: true)
                do { try await Task.sleep(for: .seconds(25)) } catch { return }
            }
        }
    }

    func synchronize(store: TotStore, active: Bool) async {
        guard !store.restoredSnapshot, store.phase == "Connected", let api = store.api else { return }
        do {
            let status: Status = try await api.get("/api/push/native")
            enabled = status.subscribed
            guard status.configured else { message = "Apple push needs configuration on your Tot host."; return }
            guard status.topic == Bundle.main.bundleIdentifier,
                  status.environment == Bundle.main.object(forInfoDictionaryKey: "TotPushEnvironment") as? String else {
                message = "The host’s Apple push setup does not match this app build."; return
            }
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else {
                if status.subscribed { try await api.post("/api/push/native", ["enabled": false]); enabled = false }
                message = settings.authorizationStatus == .denied ? "Allow notifications in iPhone Settings → Tot → Notifications." : "Enable alerts when work finishes or needs your input."
                return
            }
            let key = "Tot.notifications.\(store.connection?.instanceId ?? "")"
            guard UserDefaults.standard.object(forKey: key) as? Bool == true || status.subscribed else {
                message = "Enable alerts when work finishes or needs your input."; return
            }
            if let token {
                // After explicit disable, OS authorization remains granted. Never opt this host back in.
                guard UserDefaults.standard.object(forKey: key) as? Bool != false else { return }
                try await api.post("/api/push/native", ["token": token, "focused": active])
                enabled = true
                if let delivery = status.lastDelivery, ["failed", "uncertain", "retry"].contains(delivery.state) {
                    message = delivery.state == "retry" ? "Apple delivery is temporarily unavailable. The host will retry." : "The last Apple notification was not confirmed. Check the host’s push setup; your results remain in Tot."
                } else { message = "Alerts are enabled for completed work and requests that need your reply." }
            } else { UIApplication.shared.registerForRemoteNotifications(); message = "Registering with Apple…" }
        } catch { message = "Notification setup could not reach the host. \(error.localizedDescription)" }
    }
}

@MainActor
final class NotificationsDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NativeNotifications.shared.received(token: deviceToken)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NativeNotifications.shared.failed(error)
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions { [] }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let data = try? JSONSerialization.data(withJSONObject: response.notification.request.content.userInfo)
        await MainActor.run {
            if let data, let values = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { NativeNotifications.shared.opened(values) }
        }
    }
}
