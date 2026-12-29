import Foundation

struct Photo: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let type: String?
    let name: String
    let mimeType: String
    let sizeBytes: Int
    let url: String
    /// Native thread images are fetched through a signed asset URL rather than a legacy photo URL.
    var threadAttachment: Bool? = nil
    var htmlRender: HTMLVisualReference? = nil

    var isFile: Bool { type == "file" }
}
