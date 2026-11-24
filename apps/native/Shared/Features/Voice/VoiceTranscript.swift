import Foundation

struct VoiceTurn: Codable, Sendable {
    enum Role: String, Codable, Sendable { case user, assistant }

    let id: UUID
    let role: Role
    var text: String
}

// Committed input items are ordered; transcription completion can arrive out of order.
struct VoiceInputTurns {
    private var order: [String] = []
    private var seen: Set<String> = []
    private var completed: [String: String] = [:]

    var hasUnfinished: Bool { !order.isEmpty }

    mutating func commit(_ id: String) {
        if seen.insert(id).inserted { order.append(id) }
    }

    mutating func finish(_ id: String, text: String) -> [VoiceTurn]? {
        guard order.contains(id), completed[id] == nil else { return nil }
        completed[id] = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var turns: [VoiceTurn] = []
        while let id = order.first, let text = completed.removeValue(forKey: id) {
            order.removeFirst()
            if !text.isEmpty { turns.append(.init(id: UUID(), role: .user, text: text)) }
        }
        return turns
    }
}

struct VoiceDeliveryDrain {
    private var skipped: Set<UUID> = []
    private var stopped = false

    func canAttempt(_ id: UUID) -> Bool {
        !stopped && !skipped.contains(id)
    }

    mutating func failed(_ id: UUID, httpStatus: Int?) -> VoiceDeliveryFailure {
        let failure = VoiceDeliveryFailure(httpStatus: httpStatus)
        if failure == .skipTurn { skipped.insert(id) }
        if failure == .stopQueue { stopped = true }
        return failure
    }
}

enum VoiceDeliveryFailure {
    case skipTurn, stopQueue, retry

    init(httpStatus: Int?) {
        switch httpStatus {
        case 400: self = .skipTurn
        case 401, 403, 404, 409: self = .stopQueue
        default: self = .retry
        }
    }
}
