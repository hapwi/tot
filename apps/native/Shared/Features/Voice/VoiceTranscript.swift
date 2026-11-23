import Foundation

struct VoiceTurn: Codable, Sendable {
    enum Role: String, Codable, Sendable { case user, assistant }

    let id: UUID
    let role: Role
    var text: String
}

struct VoiceTranscript {
    struct Utterance {
        var turn: VoiceTurn
        let start: Int
        var end: Int
        var updated: ContinuousClock.Instant
        var commentary: Bool
    }

    private(set) var utterances: [Utterance] = []
    private var seen: Set<String> = []
    private var delegatedUserRanges: [(start: Int, end: Int)] = []

    mutating func append(id: String, role: VoiceTurn.Role, text: String, start: Int, end: Int,
                         commentary: Bool, now: ContinuousClock.Instant = .now) -> String? {
        guard !text.isEmpty, start >= 0, end >= start, seen.insert(id).inserted else { return nil }
        let previous = utterances.lastIndex { $0.turn.role == role }
        if let previous, start - utterances[previous].end < 1_500,
           utterances[previous].commentary == commentary,
           role == .user || !delegatedUserRanges.contains(where: {
               $0.end > utterances[previous].end && $0.end <= start
           }),
           !utterances.contains(where: {
               $0.turn.role != role && $0.end > utterances[previous].end && $0.end <= start
           }) {
            utterances[previous].end = max(utterances[previous].end, end)
            utterances[previous].turn.text += text
            utterances[previous].updated = now
            return utterances[previous].turn.text
        }
        utterances.append(.init(turn: .init(id: UUID(), role: role, text: text), start: start, end: end,
                                updated: now, commentary: commentary))
        return text
    }

    func candidate(at offset: Int) -> Utterance? {
        func matches(start: Int, end: Int) -> Bool {
            start <= offset && end >= offset - 6_000 && end <= offset + 1_500
        }
        guard let candidate = utterances.last(where: {
            $0.turn.role == .user && matches(start: $0.start, end: $0.end)
        }), !delegatedUserRanges.contains(where: {
            $0.start >= candidate.start && matches(start: $0.start, end: $0.end)
        }) else { return nil }
        return candidate
    }

    mutating func takeDelegated(_ id: UUID) -> Utterance? {
        guard let utterance = take(id) else { return nil }
        delegatedUserRanges.append((utterance.start, utterance.end))
        return utterance
    }

    mutating func takeReady(now: ContinuousClock.Instant, force: Bool, speaking: Bool) -> [Utterance] {
        let ready = utterances.sorted(by: { $0.start < $1.start }).prefix { utterance in
            if force { return true }
            let quiet = utterance.updated.duration(to: now)
            switch utterance.turn.role {
            case .user: return false // Delegation has no final marker before the session closes.
            case .assistant: return quiet >= .seconds(2) && !speaking
            }
        }
        return ready.compactMap { take($0.turn.id) }
    }

    private mutating func take(_ id: UUID) -> Utterance? {
        guard let index = utterances.firstIndex(where: { $0.turn.id == id }) else { return nil }
        return utterances.remove(at: index)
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

func voiceHistoryText(_ text: String) -> String {
    var remaining = 500
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return String(trimmed.prefix { character in
        remaining -= String(character).utf16.count
        return remaining >= 0
    })
}
