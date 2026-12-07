// Adapted from T3 Code PR #5178, ImageAttachmentViews.swift.
// Copyright (c) 2026 T3 Tools Inc. MIT; see Upstream/T3-LICENSE.txt.
import CoreGraphics
import Foundation
import ImageIO
import Observation
import UniformTypeIdentifiers

nonisolated enum ImagePreparation {
    static let previewMaxPixelSize = 240

    struct Attachment: Sendable {
        let data: Data
        let name: String
        let mime: String
    }

    struct StagedInput: Sendable {
        let name: String
        let isImage: Bool
        let data: Data
        let mime: String

        func prepare() throws -> Attachment {
            if isImage { return try ImagePreparation.attachment(data, name: name) }
            return Attachment(data: data, name: name, mime: mime)
        }
    }

    static func stagedImage(_ data: Data, name: String) -> StagedInput {
        StagedInput(name: name, isImage: true, data: data, mime: "image/jpeg")
    }

    static func stagedFile(at file: URL) throws -> StagedInput {
        let accessed = file.startAccessingSecurityScopedResource()
        defer { if accessed { file.stopAccessingSecurityScopedResource() } }
        let values = try file.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey])
        guard (values.fileSize ?? Int.max) <= 50 * 1024 * 1024 else {
            throw TotError.message("Choose a file smaller than 50 MiB.")
        }
        let type = values.contentType ?? UTType(filenameExtension: file.pathExtension)
        let bytes = try Data(contentsOf: file)
        let isImage = type?.conforms(to: .image) == true
        return StagedInput(
            name: file.lastPathComponent,
            isImage: isImage,
            data: bytes,
            mime: isImage ? "image/jpeg" : (type?.preferredMIMEType ?? "application/octet-stream")
        )
    }

    /// Fast local thumbnail for immediate composer display before full JPEG compression and upload finish.
    static func previewThumbnail(_ data: Data, maxPixelSize: Int = previewMaxPixelSize) -> CGImage? {
        guard data.count <= 50 * 1024 * 1024,
              let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0, Double(width) * Double(height) <= 64_000_000 else {
            return nil
        }
        let fast = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageIfAbsent: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
        ] as CFDictionary)
        if let fast, max(fast.width, fast.height) >= min(120, max(width, height)) { return fast }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
        ] as CFDictionary)
    }

    static func attachment(_ data: Data, name: String) throws -> Attachment {
        let stem = URL(fileURLWithPath: name).deletingPathExtension().lastPathComponent
        return Attachment(data: try jpeg(data), name: stem + ".jpg", mime: "image/jpeg")
    }

    static func attachment(fileAt file: URL) throws -> Attachment {
        try stagedFile(at: file).prepare()
    }

    static func jpeg(_ data: Data) throws -> Data {
        guard data.count <= 50 * 1024 * 1024,
              let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0, Double(width) * Double(height) <= 64_000_000,
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 2000,
                kCGImageSourceShouldCacheImmediately: true
              ] as CFDictionary) else {
            throw TotError.message("Choose a valid image of at most 64 megapixels and 50 MiB.")
        }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw TotError.message("The photo could not be prepared.")
        }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
        guard CGImageDestinationFinalize(destination), output.length <= 10 * 1024 * 1024 else {
            throw TotError.message("The prepared image exceeds 10 MiB. Choose a smaller image.")
        }
        return output as Data
    }
}

struct ComposerPendingAttachment: Identifiable, Sendable {
    enum Phase: Equatable, Sendable {
        case preparing
        case uploading
        case ready(Photo)
        case failed(String)
    }

    let id: String
    let name: String
    let isFile: Bool
    var thumbnail: CGImage?
    var phase: Phase
    var retryable: Bool

    var isInFlight: Bool { phase == .preparing || phase == .uploading }
    var failureMessage: String? {
        if case .failed(let message) = phase { return message }
        return nil
    }
}

/// Manages immediate local previews while running JPEG compression and uploads in the background,
/// preserving selection order, upload bytes, validation limits, errors, and one-tap retries.
@MainActor @Observable
final class ComposerAttachmentPipeline {
    private(set) var items: [ComposerPendingAttachment] = []

    var hasInFlight: Bool { items.contains { $0.isInFlight } }
    var isEmpty: Bool { items.isEmpty }

    private struct Slot {
        let source: ImagePreparation.StagedInput
        var prepared: ImagePreparation.Attachment?
        var task: Task<Void, Never>?
        let api: BackendClient
        let existingCount: @MainActor () -> Int
        let existingImageBytes: @MainActor () -> Int
        let isCurrentAPI: @MainActor () -> Bool
        let rememberPreview: @MainActor (Data, Photo, BackendClient) async -> Void
        let onReady: @MainActor ([Photo]) -> Void
        let onError: @MainActor (String) -> Void
    }

    @ObservationIgnored private var slots: [String: Slot] = [:]

    @discardableResult
    func enqueue(
        source: ImagePreparation.StagedInput,
        api: BackendClient,
        existingCount: @escaping @MainActor () -> Int,
        existingImageBytes: @escaping @MainActor () -> Int,
        isCurrentAPI: @escaping @MainActor () -> Bool,
        rememberPreview: @escaping @MainActor (Data, Photo, BackendClient) async -> Void,
        onReady: @escaping @MainActor ([Photo]) -> Void,
        onError: @escaping @MainActor (String) -> Void
    ) -> String? {
        guard isCurrentAPI() else { return nil }
        guard existingCount() + items.count < 100 else {
            onError("Attach up to 100 files per message.")
            return nil
        }
        let id = UUID().uuidString.lowercased()
        items.append(ComposerPendingAttachment(
            id: id,
            name: source.name,
            isFile: !source.isImage,
            thumbnail: nil,
            phase: .preparing,
            retryable: true
        ))
        slots[id] = Slot(
            source: source,
            prepared: nil,
            task: nil,
            api: api,
            existingCount: existingCount,
            existingImageBytes: existingImageBytes,
            isCurrentAPI: isCurrentAPI,
            rememberPreview: rememberPreview,
            onReady: onReady,
            onError: onError
        )
        start(id: id)
        return id
    }

    func retry(id: String) {
        guard let slot = slots[id],
              let index = items.firstIndex(where: { $0.id == id }),
              items[index].retryable,
              slot.isCurrentAPI() else { return }
        slot.task?.cancel()
        items[index].phase = slot.prepared != nil ? .uploading : .preparing
        start(id: id)
    }

    func remove(id: String) {
        let removedSlot = slots.removeValue(forKey: id)
        removedSlot?.task?.cancel()
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        let removedItem = items.remove(at: index)
        if case .ready(let photo) = removedItem.phase, let api = removedSlot?.api {
            Task { try? await api.post("/api/photo/discard", ["id": photo.id]) }
        }
        flushReady()
    }

    func reset() {
        for slot in slots.values { slot.task?.cancel() }
        slots.removeAll()
        items.removeAll()
    }

    private func start(id: String) {
        guard let slot = slots[id] else { return }
        let source = slot.source
        let existingPrepared = slot.prepared
        let api = slot.api
        let needsThumbnail = source.isImage && (items.first { $0.id == id }?.thumbnail == nil)
        let task = Task { [weak self] in
            guard let self else { return }
            if needsThumbnail {
                let thumbnail = await Task.detached(priority: .userInitiated) {
                    ImagePreparation.previewThumbnail(source.data)
                }.value
                guard !Task.isCancelled, self.slots[id] != nil, slot.isCurrentAPI() else { return }
                if let index = self.items.firstIndex(where: { $0.id == id }) {
                    self.items[index].thumbnail = thumbnail
                }
            }
            let prepared: ImagePreparation.Attachment
            if let existingPrepared {
                prepared = existingPrepared
            } else {
                do {
                    prepared = try await Task.detached(priority: .userInitiated) {
                        try source.prepare()
                    }.value
                } catch {
                    guard !Task.isCancelled, self.slots[id] != nil, slot.isCurrentAPI() else { return }
                    self.markFailed(id: id, message: error.localizedDescription, retryable: false)
                    slot.onError(error.localizedDescription)
                    return
                }
                guard !Task.isCancelled, self.slots[id] != nil, slot.isCurrentAPI() else { return }
                if prepared.mime.hasPrefix("image/") {
                    let pendingBytes = self.slots.reduce(0) { sum, entry in
                        guard entry.key != id, let other = entry.value.prepared, other.mime.hasPrefix("image/") else { return sum }
                        return sum + other.data.count
                    }
                    if slot.existingImageBytes() + pendingBytes + prepared.data.count > 80 * 1024 * 1024 {
                        let message = "Images in one message must total at most 80 MiB."
                        self.markFailed(id: id, message: message, retryable: false)
                        slot.onError(message)
                        return
                    }
                }
                self.slots[id]?.prepared = prepared
            }
            if let index = self.items.firstIndex(where: { $0.id == id }) {
                self.items[index].phase = .uploading
            }
            do {
                let photo = try await api.upload(prepared.data, name: prepared.name, mime: prepared.mime)
                if Task.isCancelled || self.slots[id] == nil || !slot.isCurrentAPI() {
                    Task { try? await api.post("/api/photo/discard", ["id": photo.id]) }
                    return
                }
                await slot.rememberPreview(prepared.data, photo, api)
                if Task.isCancelled || self.slots[id] == nil || !slot.isCurrentAPI() {
                    Task { try? await api.post("/api/photo/discard", ["id": photo.id]) }
                    return
                }
                if let index = self.items.firstIndex(where: { $0.id == id }) {
                    self.items[index].phase = .ready(photo)
                }
                self.flushReady()
            } catch is CancellationError {
            } catch {
                guard !Task.isCancelled, self.slots[id] != nil, slot.isCurrentAPI() else { return }
                self.markFailed(id: id, message: error.localizedDescription, retryable: true)
                slot.onError(error.localizedDescription)
            }
        }
        slots[id]?.task = task
    }

    private func markFailed(id: String, message: String, retryable: Bool) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        items[index].phase = .failed(message)
        items[index].retryable = retryable
    }

    private func flushReady() {
        var ready: [Photo] = []
        var callback: (@MainActor ([Photo]) -> Void)?
        while let first = items.first, case .ready(let photo) = first.phase {
            items.removeFirst()
            if let slot = slots.removeValue(forKey: first.id) {
                callback = slot.onReady
            }
            ready.append(photo)
        }
        if !ready.isEmpty { callback?(ready) }
    }
}
