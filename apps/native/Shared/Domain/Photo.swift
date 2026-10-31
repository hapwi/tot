import Foundation

struct Photo: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let type: String?
    let name: String
    let mimeType: String
    let sizeBytes: Int
    let url: String

    var isFile: Bool { type == "file" }
}
