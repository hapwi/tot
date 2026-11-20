import Foundation

/// A read-only copy of the repository rows returned by Settings. Never use it to authorize changes.
struct ProjectFolder: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let location: String?
    let remoteWorkspaceRoot: String?
    let workspaceRoot: String?
    var remote: Bool { location == "remote" }
}

@MainActor
final class ProjectFolders {
    private let file: URL?
    private(set) lazy var rows: [ProjectFolder]? = {
        guard let file, let bytes = try? Data(contentsOf: file), bytes.count <= Self.limit else { return nil }
        return try? JSONDecoder().decode([ProjectFolder].self, from: bytes)
    }()
    private static let limit = 1024 * 1024

    init(record: ConnectionRecord) {
        guard let host = UUID(uuidString: record.instanceId), let device = UUID(uuidString: record.deviceId),
              let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            file = nil
            return
        }
        file = cache.appending(path: "TotProjects-\(host)-\(device).json")
    }

    func accept(_ data: Data) {
        struct Listing: Decodable { let ready: Bool; let projects: [ProjectFolder] }
        guard let listing = try? JSONDecoder().decode(Listing.self, from: data) else { return }
        guard listing.ready else { clear(); return }
        guard rows != listing.projects else { return }
        rows = listing.projects
        guard let file else { return }
        guard let bytes = try? JSONEncoder().encode(listing.projects), bytes.count <= Self.limit else {
            try? FileManager.default.removeItem(at: file)
            return
        }
        #if os(iOS)
        try? bytes.write(to: file, options: [.atomic, .completeFileProtection])
        #else
        try? bytes.write(to: file, options: .atomic)
        #endif
    }

    func clear() {
        rows = nil
        if let file { try? FileManager.default.removeItem(at: file) }
    }
}
