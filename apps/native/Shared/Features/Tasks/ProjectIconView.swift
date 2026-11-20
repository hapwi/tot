import SwiftUI
import ImageIO

/// Uses the same authenticated, project-ID-only icon endpoint as the web task rows.
struct ProjectIconView: View {
    @Environment(TotStore.self) private var store
    let projectId: String?
    @State private var image: CGImage?
    @State private var missing = false

    private var version: String? {
        store.state?.discovery?.projects?.first { $0.id == projectId }?.faviconPath
    }

    var body: some View {
        Group {
            if version == nil || missing {
                Image(systemName: "folder").resizable().scaledToFit().foregroundStyle(.secondary)
            } else if let image {
                Image(decorative: image, scale: 2).resizable().scaledToFit().clipShape(.rect(cornerRadius: 2))
            } else { Color.clear }
        }
        .frame(width: 14, height: 14)
        .accessibilityHidden(true)
        .task(id: "\(store.connection?.instanceId ?? ""):\(projectId ?? ""):\(version ?? "")") {
            image = nil; missing = false
            guard let projectId, let version, !version.isEmpty, let api = store.api else { missing = true; return }
            do {
                let data = try await api.projectIcon(projectId, version: version)
                try Task.checkCancellation()
                guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                      let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: 64
                      ] as CFDictionary) else { missing = true; return }
                image = thumbnail
            } catch is CancellationError { }
            catch { if !Task.isCancelled { missing = true } }
        }
    }
}
