// Adapted from T3 Code PR #5178, ImageAttachmentViews.swift.
// Copyright (c) 2026 T3 Tools Inc. MIT; see Upstream/T3-LICENSE.txt.
import Foundation
import ImageIO
import UniformTypeIdentifiers

nonisolated enum ImagePreparation {
    struct Attachment: Sendable {
        let data: Data
        let name: String
        let mime: String
    }

    static func attachment(_ data: Data, name: String) throws -> Attachment {
        let stem = URL(fileURLWithPath: name).deletingPathExtension().lastPathComponent
        return Attachment(data: try jpeg(data), name: stem + ".jpg", mime: "image/jpeg")
    }

    static func attachment(fileAt file: URL) throws -> Attachment {
        let accessed = file.startAccessingSecurityScopedResource()
        defer { if accessed { file.stopAccessingSecurityScopedResource() } }
        let values = try file.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey])
        guard (values.fileSize ?? Int.max) <= 50 * 1024 * 1024 else {
            throw TotError.message("Choose a file smaller than 50 MiB.")
        }
        let type = values.contentType ?? UTType(filenameExtension: file.pathExtension)
        let bytes = try Data(contentsOf: file)
        if type?.conforms(to: .image) == true { return try attachment(bytes, name: file.lastPathComponent) }
        return Attachment(data: bytes, name: file.lastPathComponent,
                          mime: type?.preferredMIMEType ?? "application/octet-stream")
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
