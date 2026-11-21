import SwiftUI
import ImageIO

struct AttachmentImage: View {
    @Environment(TotStore.self) private var store
    let photo: Photo
    let edge: Int
    @State private var image: CGImage?
    @State private var error: String?

    var body: some View {
        Group {
            if let image { Image(decorative: image, scale: 1).resizable().scaledToFit() }
            else if let error {
                VStack(spacing: 5) {
                    Label("Image unavailable", systemImage: "photo.badge.exclamationmark")
                        .font(.tot(.caption, weight: .medium))
                    Text(error).font(.tot(.caption2)).foregroundStyle(.secondary).lineLimit(3)
                }
                .multilineTextAlignment(.center)
                .padding(8)
                .accessibilityElement(children: .combine)
            }
            else { ProgressView().accessibilityLabel("Loading image") }
        }
        .task(id: photo.id) {
            do {
                guard let api = store.api else { return }
                let data = try await api.media(photo.url)
                guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                      let decoded = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: edge
                      ] as CFDictionary) else { throw TotError.message("Image unavailable") }
                image = decoded
            } catch is CancellationError { }
            catch { self.error = error.localizedDescription }
        }
    }
}
