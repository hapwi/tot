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
    private enum Result {
        case image(CGImage)
        case failure(String)
    }
    private struct Load: Equatable {
        let key: String?
        let socket: ObjectIdentifier?
        let attempt: Int
    }
    @State private var result: (key: String, value: Result)?
    @State private var attempt = 0

    private static let thumbnails: NSCache<NSString, CGImage> = {
        let cache = NSCache<NSString, CGImage>()
        cache.totalCostLimit = 32 * 1024 * 1024
        return cache
    }()
    private static let originals: NSCache<NSString, NSData> = {
        let cache = NSCache<NSString, NSData>()
        cache.totalCostLimit = 24 * 1024 * 1024
        return cache
    }()
    static let previewEdge = 720

    var body: some View {
        let api = store.api
        let scoped = linkedImage || photo.threadAttachment == true
        let channel = scoped ? store.imageConversation : nil
        let key = api.flatMap { Self.cacheKey(photo, api: $0, linked: linkedImage, conversation: channel?.target) }
        let cached = key.flatMap { Self.thumbnails.object(forKey: $0 as NSString) }
        let current = result?.key == key ? result?.value : nil
        let loaded: CGImage? = if case .image(let image) = current { image } else { nil }
        let failure: String? = if key == nil { "Reconnect to load this image." }
            else if case .failure(let message) = current { message } else { nil }
        let image = loaded ?? (edge <= Self.previewEdge ? cached : nil)
        ZStack(alignment: .bottom) {
            if let displayed = image ?? (allowsZoom ? cached : nil) {
                if allowsZoom {
                    ZoomableAttachment(image: displayed, label: photo.name)
                    if image == nil, failure != nil {
                        status(failure).background(.regularMaterial, in: .rect(cornerRadius: 12)).padding()
                    }
                } else {
                    Image(decorative: displayed, scale: 1).resizable()
                        .aspectRatio(contentMode: fillsFrame ? .fill : .fit)
                }
            } else if thumbnailOnly || (fillsFrame && failure != nil) {
                Image(systemName: failure == nil ? "photo" : "photo.badge.exclamationmark").font(.caption)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                status(failure)
            }
        }
        .task(id: Load(key: key, socket: channel.map(ObjectIdentifier.init), attempt: attempt)) {
            guard let api, let key, image == nil, !Task.isCancelled else { return }
            result = nil
            do {
                let data: Data
                if let original = Self.originals.object(forKey: key as NSString) { data = original as Data }
                else if photo.threadAttachment == true { data = try await store.threadImage(photo) }
                else if linkedImage { data = try await store.linkedImage(photo.url) }
                else { data = try await api.media(photo.url) }
                let image = try await Self.decode(data, edge: edge <= Self.previewEdge ? Self.previewEdge : edge)
                try Task.checkCancellation()
                guard store.api === api, !scoped || store.imageConversation === channel else { return }
                if edge <= Self.previewEdge { Self.cache(image, key: key) }
                Self.cacheOriginal(data, key: key)
                result = (key, .image(image))
            } catch {
                guard !Task.isCancelled, store.api === api, !scoped || store.imageConversation === channel else { return }
                result = (key, .failure(error is CancellationError ? "Reconnect to load this image." : error.localizedDescription))
            }
        }
    }

    @ViewBuilder private func status(_ failure: String?) -> some View {
        if let failure {
            VStack(spacing: 5) {
                Label("Image unavailable", systemImage: "photo.badge.exclamationmark")
                    .font(.tot(.caption, weight: .medium))
                if allowsZoom {
                    Text(failure).font(.tot(.caption2)).foregroundStyle(.secondary).lineLimit(3)
                    Button("Try again") { attempt += 1 }.frame(minHeight: 44)
                }
            }
            .multilineTextAlignment(.center)
            .padding(8)
        } else {
            ProgressView().accessibilityLabel("Loading image")
        }
    }

    static func rememberUpload(_ data: Data, photo: Photo, api: BackendClient) async {
        guard !photo.isFile, let key = cacheKey(photo, api: api),
              let image = try? await decode(data, edge: previewEdge) else { return }
        cache(image, key: key)
        cacheOriginal(data, key: key)
    }

    static func carryPreviews(from uploads: [Photo], to saved: [Photo], api: BackendClient, conversation: ConversationTarget?) {
        guard uploads.count == saved.count else { return }
        for (upload, photo) in zip(uploads, saved) where !upload.isFile && !photo.isFile {
            guard let from = cacheKey(upload, api: api),
                  let to = cacheKey(photo, api: api, conversation: conversation) else { continue }
            if let image = thumbnails.object(forKey: from as NSString) { cache(image, key: to) }
        }
    }

    private static func cacheKey(_ photo: Photo, api: BackendClient, linked: Bool = false, conversation: ConversationTarget? = nil) -> String? {
        var parts = [api.imageCacheID.uuidString, photo.id, photo.url]
        if photo.threadAttachment == true || linked {
            guard let conversation else { return nil }
            parts += [photo.threadAttachment == true ? "attachment" : "link", conversation.environmentId, conversation.threadId]
        }
        return parts.joined(separator: "\u{0}")
    }

    private static func cache(_ image: CGImage, key: String) {
        thumbnails.setObject(image, forKey: key as NSString, cost: image.bytesPerRow * image.height)
    }

    private static func cacheOriginal(_ data: Data, key: String) {
        guard data.count <= 12 * 1024 * 1024 else { return }
        originals.setObject(data as NSData, forKey: key as NSString, cost: data.count)
    }

    @concurrent nonisolated private static func decode(_ data: Data, edge: Int) async throws -> CGImage {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: edge
              ] as CFDictionary) else { throw TotError.message("This image could not be decoded.") }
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
