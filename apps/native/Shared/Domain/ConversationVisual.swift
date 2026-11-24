import Foundation

/// Display-ready data from the shared desktop tool projections.
struct ConversationVisual: Codable, Equatable, Sendable {
    enum Kind: String, Codable, Sendable { case usage, routines, image, html }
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
    var html: HTMLVisualReference? = nil

    /// Stale loading and live progress never survive an app restart.
    var canRestore: Bool {
        switch kind {
        case .usage: usage != nil
        case .routines: routines != nil
        case .image: image?.status.active == false
        case .html: html != nil
        }
    }
}

/// Width and height samples measured when the host publishes the document.
struct HTMLVisualReference: Codable, Equatable, Sendable {
    let attachmentId, title: String
    let height: Double
    let heights: [[Double]]?

    func frameHeight(at width: Double, contentHeight: Double? = nil) -> Double {
        let samples = (heights ?? []).filter { $0.count == 2 && $0.allSatisfy(\.isFinite) && $0[0] > 0 }
            .sorted { $0[0] < $1[0] }
        func measured(at width: Double) -> Double? {
            guard let last = samples.last else { return nil }
            guard let upper = samples.firstIndex(where: { $0[0] >= width }) else { return last[1] }
            let lower = samples[upper][0] == width ? upper : max(0, upper - 1)
            return max(samples[lower][1], samples[upper][1])
        }
        let cap = measured(at: 728).map { $0 > height ? height : 2_000 } ?? height
        return max(80, min(2_000, cap, (contentHeight ?? measured(at: width) ?? height).rounded()))
    }
}

/// Setup state comes from the desktop flow classifier and the host's saved persona catalog.
struct PersonaSetup: Codable, Equatable, Sendable {
    enum Phase: String, Codable, Sendable { case creating, input, review, draft, saved, failed }
    let phase: Phase
    let id, name, requestId: String?
    let updating: Bool?
}
