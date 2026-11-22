import SwiftUI
import ImageIO

/// Uses the same authenticated, project-ID-only icon endpoint as the web task rows.
struct ProjectIconView: View {
    @Environment(TotStore.self) private var store
    let projectId: String?
    var size: CGFloat = 14
    @State private var loadedIcon: (scope: [String], image: CGImage)?

    var body: some View {
        let project = store.state?.discovery?.projects?.first { $0.id == projectId }
        let version = project?.faviconVersion ?? project?.faviconPath
        let scope: [String]? = store.connection.flatMap { connection in
            projectId.map { [connection.instanceId, connection.origin, connection.deviceId, $0] }
        }
        Group {
            if let loadedIcon, loadedIcon.scope == scope {
                Image(decorative: loadedIcon.image, scale: 2).resizable().scaledToFit().clipShape(.rect(cornerRadius: 2))
            } else {
                Image(systemName: "folder").resizable().scaledToFit().foregroundStyle(.secondary)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .task(id: (scope ?? []) + [version ?? ""]) {
            guard let scope, let projectId, let version, !version.isEmpty, let api = store.api else { return }
            do {
                let data = try await api.projectIcon(projectId, version: version)
                try Task.checkCancellation()
                guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                      let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: 64
                      ] as CFDictionary) else { return }
                loadedIcon = (scope, thumbnail)
            } catch {
                // Keep the last decoded image for this project while refreshed metadata is unavailable.
            }
        }
    }
}
