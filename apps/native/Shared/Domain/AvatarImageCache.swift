import CryptoKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Versioned thumbnails for the paired device only. Disk I/O and ImageIO never run on the UI actor.
actor AvatarImageCache {
    static let shared = AvatarImageCache()

    struct Thumbnail: Sendable {
        let image: CGImage
        let version: String
    }

    private struct Saved: Codable {
        let version: String
        let data: Data
    }

    private func folder(_ record: ConnectionRecord) -> URL? {
        guard let host = UUID(uuidString: record.instanceId), let device = UUID(uuidString: record.deviceId),
              let root = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        return root.appending(path: "TotAvatars-\(host)-\(device)")
    }

    private func file(_ key: String, for record: ConnectionRecord) -> URL? {
        let digest = SHA256.hash(data: Data((record.origin + "\u{0}" + key).utf8))
        return folder(record)?.appending(path: digest.map { String(format: "%02x", $0) }.joined())
    }

    func read(_ key: String, for record: ConnectionRecord) -> Thumbnail? {
        guard let file = file(key, for: record), let data = try? Data(contentsOf: file),
              data.count <= 256 * 1024, let saved = try? PropertyListDecoder().decode(Saved.self, from: data),
              let source = CGImageSourceCreateWithData(saved.data as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
        return Thumbnail(image: image, version: saved.version)
    }

    func accept(_ data: Data, key: String, version: String, record: ConnectionRecord, size: Int) -> CGImage? {
        guard data.count <= 8 * 1024 * 1024, let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceCreateThumbnailWithTransform: true,
                  kCGImageSourceThumbnailMaxPixelSize: size
              ] as CFDictionary) else { return nil }
        if let folder = folder(record), let file = file(key, for: record) {
            store(image, version: version, in: folder, file: file)
        }
        return image
    }

    private func store(_ image: CGImage, version: String, in folder: URL, file: URL) {
        let bytes = NSMutableData()
        guard let writer = CGImageDestinationCreateWithData(bytes, UTType.png.identifier as CFString, 1, nil) else { return }
        CGImageDestinationAddImage(writer, image, nil)
        guard CGImageDestinationFinalize(writer),
              let encoded = try? PropertyListEncoder().encode(Saved(version: version, data: bytes as Data)),
              encoded.count <= 256 * 1024 else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? encoded.write(to: file, options: [.atomic, .completeFileProtection])
        let properties: [URLResourceKey] = [.contentModificationDateKey]
        if let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: properties), files.count > 96 {
            let newest = files.map { ($0, (try? $0.resourceValues(forKeys: Set(properties)).contentModificationDate) ?? .distantPast) }
                .sorted { $0.1 > $1.1 }
            for (url, _) in newest.dropFirst(96) { try? FileManager.default.removeItem(at: url) }
        }
    }

    func clear(_ record: ConnectionRecord) {
        if let folder = folder(record) { try? FileManager.default.removeItem(at: folder) }
    }
}
