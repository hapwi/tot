import SwiftUI

/// Uses the same authenticated, project-ID-only icon endpoint as the web task rows.
struct ProjectIconView: View {
    @Environment(TotStore.self) private var store
    let projectId: String?
    var size: CGFloat = 14
    @State private var loadedIcon: (scope: [String], image: CGImage)?

    var body: some View {
        let projects = store.state?.discovery?.projects
        let project = projects?.first { $0.id == projectId }
        let version = project?.faviconVersion ?? project?.faviconPath
        let scope: [String]? = store.connection.flatMap { connection in
            projectId.map { [connection.instanceId, connection.origin, connection.deviceId, $0] }
        }
        let canShowIcon = projects == nil || version?.isEmpty == false
        Group {
            if canShowIcon, let loadedIcon, loadedIcon.scope == scope {
                Image(decorative: loadedIcon.image, scale: 2).resizable().scaledToFit().clipShape(.rect(cornerRadius: 2))
            } else {
                Image(systemName: "folder").resizable().scaledToFit().foregroundStyle(.secondary)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .task(id: (scope ?? []) + [version ?? "", String(canShowIcon)]) {
            guard canShowIcon, let scope, let projectId, let api = store.api else { return }
            let key = "project:" + projectId
            let cache = AvatarImageCache.shared
            let cached = await cache.read(key, for: api.record)
            guard !Task.isCancelled, store.api === api else { return }
            if let cached { loadedIcon = (scope, cached.image) }
            guard let version, !version.isEmpty, version != cached?.version else { return }
            do {
                let data = try await api.projectIcon(projectId, version: version)
                guard !Task.isCancelled, store.api === api,
                      let image = await cache.accept(data, key: key, version: version, record: api.record, size: 64),
                      !Task.isCancelled, store.api === api else { return }
                loadedIcon = (scope, image)
            } catch {
                // Keep the saved thumbnail during a transient reconnect.
            }
        }
    }
}
