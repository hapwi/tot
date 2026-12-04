import SwiftUI
import ImageIO
import UIKit

struct AttachmentImage: View {
    @Environment(TotStore.self) private var store
    let photo: Photo
    let edge: Int
    var allowsZoom = false
    var linkedImage = false
    var thumbnailOnly = false
    var fillsFrame = false
    @State private var loaded: CGImage?
    @State private var error: String?
    @State private var loadedKey: String?
    @State private var attempt = 0

    private static let thumbnails: NSCache<NSString, CGImage> = {
        let cache = NSCache<NSString, CGImage>()
        cache.totalCostLimit = 32 * 1024 * 1024
        return cache
    }()
    static let previewEdge = 720

    private var ready: Bool { (!linkedImage && photo.threadAttachment != true) || store.linkedImagesReady }

    var body: some View {
        let api = store.api
        let key = api.map { Self.cacheKey(photo, api: $0) }
        let cached = key.flatMap { edge <= Self.previewEdge ? Self.thumbnails.object(forKey: $0 as NSString) : nil }
        let image = cached ?? (key == loadedKey ? loaded : nil)
        let failure = key == loadedKey ? error : nil
        Group {
            if let image {
                if allowsZoom { ZoomableAttachment(image: image, label: photo.name) }
                else {
                    Image(decorative: image, scale: 1).resizable()
                        .aspectRatio(contentMode: fillsFrame ? .fill : .fit)
                }
            } else if thumbnailOnly || (fillsFrame && failure != nil) {
                Image(systemName: failure == nil ? "photo" : "photo.badge.exclamationmark").font(.caption)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let failure {
                VStack(spacing: 5) {
                    Label("Image unavailable", systemImage: "photo.badge.exclamationmark")
                        .font(.tot(.caption, weight: .medium))
                    if allowsZoom {
                        Text(failure).font(.tot(.caption2)).foregroundStyle(.secondary).lineLimit(3)
                        Button("Try again") { attempt += 1 }
                            .frame(minHeight: 44)
                    }
                }
                .multilineTextAlignment(.center)
                .padding(8)
            } else {
                ProgressView().accessibilityLabel("Loading image")
            }
        }
        .task(id: [key ?? "", String(ready), String(attempt)]) {
            guard let api, let key, ready, image == nil else { return }
            loadedKey = key
            loaded = nil
            error = nil
            do {
                let data: Data
                if photo.threadAttachment == true { data = try await store.threadImage(photo) }
                else if linkedImage { data = try await store.linkedImage(photo.url) }
                else { data = try await api.media(photo.url) }
                let image = try await Self.decode(data, edge: edge <= Self.previewEdge ? Self.previewEdge : edge)
                try Task.checkCancellation()
                guard store.api === api else { return }
                if edge <= Self.previewEdge { Self.cache(image, key: key) }
                loaded = image
            } catch is CancellationError { }
            catch {
                guard !Task.isCancelled, store.api === api else { return }
                self.error = error.localizedDescription
            }
        }
    }

    static func rememberUpload(_ data: Data, photo: Photo, api: BackendClient) async {
        guard !photo.isFile, let image = try? await decode(data, edge: previewEdge) else { return }
        cache(image, key: cacheKey(photo, api: api))
    }

    static func carryPreviews(from uploads: [Photo], to saved: [Photo], api: BackendClient) {
        guard uploads.count == saved.count else { return }
        for (upload, photo) in zip(uploads, saved) where !upload.isFile && !photo.isFile {
            if let image = thumbnails.object(forKey: cacheKey(upload, api: api) as NSString) {
                cache(image, key: cacheKey(photo, api: api))
            }
        }
    }

    private static func cacheKey(_ photo: Photo, api: BackendClient) -> String {
        [api.record.instanceId, api.record.deviceId, photo.id, photo.url].joined(separator: "\u{0}")
    }

    private static func cache(_ image: CGImage, key: String) {
        thumbnails.setObject(image, forKey: key as NSString, cost: image.bytesPerRow * image.height)
    }

    @concurrent nonisolated private static func decode(_ data: Data, edge: Int) async throws -> CGImage {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: edge
              ] as CFDictionary) else { throw TotError.message("Image unavailable") }
        return image
    }
}

private struct ZoomableAttachment: UIViewRepresentable {
    let image: CGImage
    let label: String

    func makeUIView(context: Context) -> AttachmentZoomScrollView { AttachmentZoomScrollView() }

    func updateUIView(_ view: AttachmentZoomScrollView, context: Context) {
        view.setImage(image, label: label)
    }
}

private final class AttachmentZoomScrollView: UIScrollView, UIScrollViewDelegate {
    private let imageView = UIImageView()
    private var fittedSize = CGSize.zero
    private var source: CGImage?

    init() {
        super.init(frame: .zero)
        delegate = self
        maximumZoomScale = 5
        contentInsetAdjustmentBehavior = .never
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        imageView.isAccessibilityElement = true
        imageView.accessibilityTraits = .image
        imageView.accessibilityCustomActions = [
            UIAccessibilityCustomAction(name: "Zoom in") { [weak self] _ in
                guard let self else { return false }
                setZoomScale(min(maximumZoomScale, zoomScale * 2), animated: !UIAccessibility.isReduceMotionEnabled)
                return true
            },
            UIAccessibilityCustomAction(name: "Reset zoom") { [weak self] _ in
                guard let self else { return false }
                setZoomScale(minimumZoomScale, animated: !UIAccessibility.isReduceMotionEnabled)
                return true
            },
        ]
        addSubview(imageView)
        let tap = UITapGestureRecognizer(target: self, action: #selector(toggleZoom(_:)))
        tap.numberOfTapsRequired = 2
        addGestureRecognizer(tap)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func setImage(_ image: CGImage, label: String) {
        imageView.accessibilityLabel = label
        guard source !== image else { return }
        source = image
        imageView.image = UIImage(cgImage: image)
        fittedSize = .zero
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let source, bounds.width > 0, bounds.height > 0, bounds.size != fittedSize else { return }
        fittedSize = bounds.size
        setZoomScale(minimumZoomScale, animated: false)
        let width = CGFloat(source.width), height = CGFloat(source.height)
        let fit = min(bounds.width / width, bounds.height / height)
        let size = CGSize(width: width * fit, height: height * fit)
        imageView.frame = CGRect(origin: .zero, size: size)
        contentSize = size
        centerImage()
        contentOffset = CGPoint(x: -contentInset.left, y: -contentInset.top)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { centerImage() }

    private func centerImage() {
        let horizontal = max(0, (bounds.width - contentSize.width) / 2)
        let vertical = max(0, (bounds.height - contentSize.height) / 2)
        let inset = UIEdgeInsets(top: vertical, left: horizontal, bottom: vertical, right: horizontal)
        if contentInset != inset { contentInset = inset }
    }

    @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
        let animate = !UIAccessibility.isReduceMotionEnabled
        if zoomScale > minimumZoomScale {
            setZoomScale(minimumZoomScale, animated: animate)
        } else {
            let location = tap.location(in: imageView)
            let scale = min(2.5, maximumZoomScale)
            let width = bounds.width / scale, height = bounds.height / scale
            zoom(to: CGRect(x: location.x - width / 2, y: location.y - height / 2, width: width, height: height), animated: animate)
        }
    }
}
