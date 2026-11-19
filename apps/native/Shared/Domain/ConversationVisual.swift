import Foundation

/// Display-ready data from the shared desktop tool projections.
struct ConversationVisual: Codable, Equatable, Sendable {
    enum Kind: String, Codable, Sendable { case usage, routines, image }
    struct Lookup: Codable, Hashable, Sendable { let threadId, itemId: String }

    struct Usage: Codable, Equatable, Sendable {
        struct Pool: Codable, Equatable, Identifiable, Sendable {
            let id, label: String
            let windows: [Window]
        }
        struct Window: Codable, Equatable, Identifiable, Sendable {
            let id, label: String
            let remaining: Double
            let nextResetAt: Double?
        }
        struct Notice: Codable, Hashable, Sendable { let subject, message: String }
        struct Link: Codable, Hashable, Sendable { let label, url: String }
        let checkedAt: String
        let firstResetAt: Double?
        let pools: [Pool]
        let notices: [Notice]
        let links: [Link]
    }

    struct Routines: Codable, Equatable, Sendable {
        struct Entry: Codable, Equatable, Identifiable, Sendable {
            let id, title: String
            let enabled: Bool
            let timing: String?
        }
        let checkedAt: String
        let total: Int
        let entries: [Entry]
    }

    struct Image: Codable, Equatable, Sendable {
        enum Status: String, Codable, Sendable {
            case pending, running, completed, failed, cancelled
            var active: Bool { self == .pending || self == .running }
        }
        let status: Status
        let personaName: String?
    }

    struct PersonaImage: Decodable, Equatable, Sendable {
        let id, threadId: String
        let sourceMessageId: String?
        let status: Image.Status
        var cardId: String { "visual:\(threadId):\(id)" }
    }

    let kind: Kind
    var lookup: Lookup? = nil
    var usage: Usage? = nil
    var routines: Routines? = nil
    var image: Image? = nil

    /// Stale loading and live progress never survive an app restart.
    var canRestore: Bool {
        switch kind {
        case .usage: usage != nil
        case .routines: routines != nil
        case .image: image?.status.active == false
        }
    }
}

/// Setup state comes from the desktop flow classifier and the host's saved persona catalog.
struct PersonaSetup: Codable, Equatable, Sendable {
    enum Phase: String, Codable, Sendable { case creating, input, review, draft, saved, failed }
    let phase: Phase
    let id, name, requestId: String?
    let updating: Bool?
}
