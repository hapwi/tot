import Foundation
import CoreTransferable
import UniformTypeIdentifiers

struct DroppedAttachment: Transferable, Sendable {
    let data: Data?
    let file: URL?

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(importedContentType: .png) { data in try importImage(data) }
        DataRepresentation(importedContentType: .jpeg) { data in try importImage(data) }
        DataRepresentation(importedContentType: .heic) { data in try importImage(data) }
        DataRepresentation(importedContentType: .image) { data in
            try importImage(data)
        }
        FileRepresentation(importedContentType: .pdf) { received in try importFile(received.file) }
        FileRepresentation(importedContentType: .plainText) { received in try importFile(received.file) }
        FileRepresentation(importedContentType: .item) { received in
            try importFile(received.file)
        }
        ProxyRepresentation(importing: { (url: URL) in
            try importFile(url)
        })
    }

    func preparedForUpload(imageName: String) throws -> (data: Data, name: String, mime: String) {
        if let data { return (try ImagePreparation.jpeg(data), imageName + ".jpg", "image/jpeg") }
        guard let file else { throw TotError.message("Choose a local file to attach.") }
        let values = try file.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey])
        guard (values.fileSize ?? Int.max) <= 50 * 1024 * 1024
        else { throw TotError.message("Choose a file smaller than 50 MiB.") }
        let type = values.contentType ?? UTType(filenameExtension: file.pathExtension)
        let bytes = try Data(contentsOf: file)
        if type?.conforms(to: .image) == true {
            return (try ImagePreparation.jpeg(bytes), file.deletingPathExtension().lastPathComponent + ".jpg", "image/jpeg")
        }
        return (bytes, file.lastPathComponent, type?.preferredMIMEType ?? "application/octet-stream")
    }

    func discardCopy() {
        if let file { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    }

    private static func importImage(_ data: Data) throws -> Self {
        guard data.count <= 50 * 1024 * 1024 else { throw TotError.message("Choose an image smaller than 50 MiB.") }
        return DroppedAttachment(data: data, file: nil)
    }

    private static func importFile(_ url: URL) throws -> Self {
        guard url.isFileURL else { throw TotError.message("Choose a local file to attach.") }
        let granted = url.startAccessingSecurityScopedResource()
        defer { if granted { url.stopAccessingSecurityScopedResource() } }
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? Int.max
        guard size <= 50 * 1024 * 1024 else { throw TotError.message("Choose a file smaller than 50 MiB.") }
        let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let copy = directory.appending(path: url.lastPathComponent)
        do {
            try FileManager.default.copyItem(at: url, to: copy)
            #if os(iOS)
            try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: copy.path)
            #endif
            return DroppedAttachment(data: nil, file: copy)
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }
}
