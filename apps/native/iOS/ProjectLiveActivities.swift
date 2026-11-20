import ActivityKit
import ImageIO
import SwiftUI
import UIKit

private typealias WorkActivity = Activity<ProjectWorkAttributes>

private struct LiveProject: Equatable {
    let key: String
    let id: String?
    let name: String
    let environmentId: String?
    let iconVersion: String?
    let run: String
    var state: ProjectWorkAttributes.ContentState

    init?(_ group: ProjectActivity, catalog: [ComposerConfiguration.Project]) {
        let lead = group.agents.first { $0.attention == "approval" } ??
            group.agents.first { $0.attention == "question" } ?? group.agents.first
        guard let lead else { return nil }
        key = group.id
        id = group.projectId
        environmentId = lead.environmentId
        name = String((group.project ?? "Project work").prefix(80))
        iconVersion = catalog.first { $0.id == group.projectId }?.faviconPath
        run = lead.runId ?? lead.startedAt ?? lead.threadId
        let phase: ProjectWorkPhase = group.needsApproval ? .approval : group.needsAnswer ? .question : group.paused ? .paused : .working
        state = .init(title: String(lead.title.prefix(120)), status: phase.rawValue, count: group.agents.count,
                      startedAt: lead.startedAt.flatMap(NativeTimestampParser.parse)?.timeIntervalSince1970 ?? 0)
    }
}

private struct LiveProjectsSnapshot: Equatable {
    let instance: String?
    let device: String?
    let enabled: Bool
    let authorized: Bool
    let checkedAt: String?
    let projects: [LiveProject]?
}

struct ProjectLiveActivitySync: ViewModifier {
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var phase
    @AppStorage("Tot.liveProjectWork") private var enabled = true
    @State private var manager = ProjectLiveActivities()

    func body(content: Content) -> some View {
        let inventory = store.state?.agents
        let verified = phase == .active && store.phase == "Connected" && !store.restoredSnapshot &&
            inventory?.checkedAt?.isEmpty == false && (inventory?.errors ?? []).isEmpty && (inventory?.unverified ?? []).isEmpty &&
            inventory?.agents.allSatisfy { $0.value != nil } == true &&
            store.connection?.instanceId == store.state?.instanceId
        let catalog = store.state?.discovery?.projects ?? []
        let snapshot = LiveProjectsSnapshot(instance: store.connection?.instanceId, device: store.connection?.deviceId,
            enabled: enabled && store.phase != "Pairing required" && !(phase == .active && store.connection == nil && store.phase == "Disconnected"),
            authorized: ActivityAuthorizationInfo().areActivitiesEnabled, checkedAt: verified ? inventory?.checkedAt : nil,
            projects: verified ? store.projectActivity.compactMap { LiveProject($0, catalog: catalog) } : nil)
        content.task(id: snapshot) { await manager.apply(snapshot, api: store.api) }
    }
}

@MainActor
private final class ProjectLiveActivities {
    private var missingSince: [String: Date] = [:]
    private var tokenTasks: [String: Task<Void, Never>] = [:]
    private var currentDevice: String?
    // Respect a swipe to dismiss for the duration of the same run, including across app launches.
    private var shown: [String: String] = [:]

    func apply(_ snapshot: LiveProjectsSnapshot, api: BackendClient?) async {
        if currentDevice != snapshot.device {
            tokenTasks.values.forEach { $0.cancel() }
            tokenTasks.removeAll()
            missingSince.removeAll()
            currentDevice = snapshot.device
            shown = snapshot.device.flatMap { UserDefaults.standard.dictionary(forKey: "Tot.shownActivities." + $0) as? [String: String] } ?? [:]
        }
        let activities = WorkActivity.activities
        let ids = Set(activities.map(\.id))
        for id in tokenTasks.keys where !ids.contains(id) {
            tokenTasks.removeValue(forKey: id)?.cancel()
            if let api { await unregister(id, api: api) }
        }
        for activity in activities {
            if !snapshot.enabled || (snapshot.instance != nil && activity.attributes.instanceId != snapshot.instance) {
                tokenTasks.removeValue(forKey: activity.id)?.cancel()
                await Self.end(activity.id)
                if activity.attributes.instanceId == snapshot.instance, let api { await unregister(activity.id, api: api) }
            }
        }
        guard !Task.isCancelled else { return }
        guard snapshot.enabled, snapshot.authorized else { save([:]); return }
        guard let projects = snapshot.projects, let instance = snapshot.instance, let api else { return }
        let active = activities.filter { $0.attributes.instanceId == instance && [.active, .stale].contains($0.activityState) }
        let keys = Set(projects.map(\.key))
        missingSince = missingSince.filter { ids.contains($0.key) }
        let checked = snapshot.checkedAt.flatMap(NativeTimestampParser.parse) ?? .now
        for activity in active where keys.contains(activity.attributes.projectKey) { missingSince[activity.id] = nil }
        let visibleKeys = Set(active.map { $0.attributes.projectKey })
        save(shown.filter { keys.contains($0.key) || visibleKeys.contains($0.key) })
        for activity in active where !keys.contains(activity.attributes.projectKey) {
            let since = missingSince[activity.id] ?? checked
            missingSince[activity.id] = since
            guard checked.timeIntervalSince(since) >= 10 else { continue }
            var final = activity.content.state
            final.status = "finished"
            final.count = 0
            tokenTasks.removeValue(forKey: activity.id)?.cancel()
            await Self.end(activity.id, final: final)
            await unregister(activity.id, api: api)
        }
        for project in projects {
            guard !Task.isCancelled else { return }
            let existing = active.first { $0.attributes.projectKey == project.key }
            var state = project.state
            if state.startedAt <= 0 { state.startedAt = existing?.content.state.startedAt ?? Date.now.timeIntervalSince1970 }
            let content = ActivityContent(state: state, staleDate: .now.addingTimeInterval(900),
                                          relevanceScore: state.phase.needsPerson ? 1 : 0.5)
            if let existing {
                watchToken(of: existing, api: api)
                if existing.content.state != state || existing.content.staleDate.map({ $0.timeIntervalSinceNow < 300 }) != false {
                    await Self.update(existing.id, content: content)
                }
            } else if shown[project.key] != project.run {
                var icon: Data?
                if let id = project.id, let version = project.iconVersion,
                   let data = try? await api.projectIcon(id, version: version, environmentId: project.environmentId) {
                    icon = Self.smallIcon(data)
                }
                guard !Task.isCancelled else { return }
                let attributes = ProjectWorkAttributes(instanceId: instance, projectKey: project.key, projectName: project.name, icon: icon)
                guard let activity = try? WorkActivity.request(attributes: attributes, content: content, pushType: .token) else { continue }
                watchToken(of: activity, api: api)
            } else { continue }
            var updated = shown
            updated[project.key] = project.run
            save(updated)
        }
    }

    // Reacquire ActivityKit's handle on the executor that performs the async mutation.
    private nonisolated static func end(_ id: String, final: ProjectWorkAttributes.ContentState? = nil) async {
        guard let activity = WorkActivity.activities.first(where: { $0.id == id }) else { return }
        let content = final.map { ActivityContent(state: $0, staleDate: nil) }
        await activity.end(content, dismissalPolicy: final == nil ? .immediate : .after(.now.addingTimeInterval(600)))
    }

    private nonisolated static func update(_ id: String, content: ActivityContent<ProjectWorkAttributes.ContentState>) async {
        guard let activity = WorkActivity.activities.first(where: { $0.id == id }) else { return }
        await activity.update(content)
    }

    private func unregister(_ id: String, api: BackendClient) async {
        try? await api.post("/api/push/native/live-activity", ["activityId": id, "ended": true])
    }

    private func save(_ values: [String: String]) {
        guard shown != values, let currentDevice else { return }
        shown = values
        UserDefaults.standard.set(values, forKey: "Tot.shownActivities." + currentDevice)
    }

    private func watchToken(of activity: WorkActivity, api: BackendClient) {
        guard tokenTasks[activity.id] == nil else { return }
        tokenTasks[activity.id] = Task {
            var registered: Data?
            @MainActor func register(_ token: Data) async {
                guard token != registered else { return }
                var delay = 2
                while !Task.isCancelled, [.active, .stale].contains(activity.activityState) {
                    do {
                        try await api.post("/api/push/native/live-activity", ["activityId": activity.id,
                            "projectKey": activity.attributes.projectKey, "token": token.map { String(format: "%02x", $0) }.joined()])
                        registered = token
                        return
                    } catch {
                        if case TotError.http(let status, _) = error, [401, 403, 400].contains(status) { return }
                        do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                        delay = min(delay * 2, 300)
                    }
                }
            }
            if let token = activity.pushToken { await register(token) }
            for await token in activity.pushTokenUpdates {
                guard !Task.isCancelled else { break }
                await register(token)
            }
        }
    }

    private static func smallIcon(_ data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        for size in [48, 32, 24, 16] {
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: size]
            if let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
               let png = UIImage(cgImage: image).pngData(), png.count <= 1500 { return png }
        }
        return nil
    }
}
