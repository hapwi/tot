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
    private var retiredUserThrough = -1

    mutating func append(id: String, role: VoiceTurn.Role, text: String, start: Int, end: Int,
                         commentary: Bool, now: ContinuousClock.Instant = .now) -> String? {
        guard !text.isEmpty, start >= 0, end >= start, seen.insert(id).inserted else { return nil }
        let previous = utterances.lastIndex { $0.turn.role == role }
        if let previous, start - utterances[previous].end < 1_500,
           utterances[previous].commentary == commentary,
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
        guard let candidate = utterances.last(where: {
            $0.turn.role == .user && $0.start <= offset && $0.end >= offset - 6_000 && $0.end <= offset + 1_500
        }), candidate.end > retiredUserThrough else { return nil }
        return candidate
    }

    mutating func takePreceding(_ utterance: Utterance) -> [Utterance] {
        let ids = utterances.filter { $0.turn.id != utterance.turn.id && $0.end <= utterance.start }.map(\.turn.id)
        return ids.compactMap { take($0) }
    }

    mutating func takeReady(now: ContinuousClock.Instant, force: Bool, listening: Bool,
                            speaking: Bool, awaitingDelegation: Bool) -> [Utterance] {
        let ready = utterances.sorted(by: { $0.start < $1.start }).prefix { utterance in
            if force { return true }
            let quiet = utterance.updated.duration(to: now)
            switch utterance.turn.role {
            case .user: return quiet >= .seconds(4) && !awaitingDelegation && !listening
            case .assistant: return quiet >= .seconds(2) && !speaking
            }
        }
        return ready.compactMap { take($0.turn.id) }
    }

    @discardableResult
    mutating func take(_ id: UUID) -> Utterance? {
        guard let index = utterances.firstIndex(where: { $0.turn.id == id }) else { return nil }
        let utterance = utterances.remove(at: index)
        if utterance.turn.role == .user { retiredUserThrough = max(retiredUserThrough, utterance.end) }
        return utterance
    }
}
