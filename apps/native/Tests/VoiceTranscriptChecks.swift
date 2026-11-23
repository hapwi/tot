import Foundation

@main struct VoiceTranscriptChecks {
    static func main() {
        let now = ContinuousClock.now
        var transcript = VoiceTranscript()
        _ = transcript.append(id: "u1", role: .user, text: "Hello", start: 100, end: 500, commentary: false, now: now)
        _ = transcript.append(id: "a1", role: .assistant, text: "Hello there.", start: 450, end: 1_000, commentary: false, now: now)
        _ = transcript.append(id: "u2", role: .user, text: " again.", start: 500, end: 700, commentary: false, now: now)
        precondition(transcript.append(id: "u2", role: .user, text: " again.", start: 500, end: 700, commentary: false, now: now) == nil)
        _ = transcript.append(id: "u3", role: .user, text: "Check the draft", start: 1_200, end: 1_500, commentary: false, now: now)
        _ = transcript.append(id: "u4", role: .user, text: " pull request.", start: 1_500, end: 1_800, commentary: false, now: now)

        let late = now + .seconds(15)
        precondition(transcript.takeReady(now: late, force: false, speaking: false).isEmpty)
        let delegated = transcript.candidate(at: 1_800)!
        precondition(delegated.turn.text == "Check the draft pull request.")
        precondition(transcript.takeDelegated(delegated.turn.id)?.turn.id == delegated.turn.id)
        precondition(transcript.candidate(at: 1_800) == nil, "A replay must not fall back to the earlier casual turn.")
        precondition(transcript.candidate(at: 700)?.turn.text == "Hello again.",
                     "An earlier utterance must remain available to an out-of-order delegation.")

        let rejected = UUID(), valid = UUID()
        let durableQueue = [rejected, valid]
        var drain = VoiceDeliveryDrain()
        precondition(drain.failed(rejected, httpStatus: 400) == .skipTurn)
        precondition(durableQueue.first(where: drain.canAttempt) == valid)
        precondition(drain.failed(valid, httpStatus: 503) == .retry && drain.canAttempt(valid))
        precondition(VoiceDeliveryDrain().canAttempt(rejected), "A fresh drain can retry the retained item.")
        for status in [401, 403] {
            var authDrain = VoiceDeliveryDrain()
            precondition(authDrain.failed(rejected, httpStatus: status) == .stopQueue)
            precondition(durableQueue.first(where: authDrain.canAttempt) == nil)
        }
        precondition(voiceHistoryText(String(repeating: "😀", count: 251)) == String(repeating: "😀", count: 250))
        precondition(voiceHistoryText(String(repeating: "a", count: 499) + "😀") == String(repeating: "a", count: 499))

        let longReply = String(repeating: "The explanation continues. ", count: 600) + "Final words."
        _ = transcript.append(id: "a2", role: .assistant, text: longReply, start: 2_000, end: 60_000, commentary: false, now: now)
        let closing = transcript.takeReady(now: now, force: true, speaking: true)
        precondition(closing.map(\.turn.text) == ["Hello again.", "Hello there.", longReply])
        let repeatedClose = transcript.takeReady(now: now, force: true, speaking: false)
        precondition(repeatedClose.isEmpty)
        print("Live Voice preserves overlapping speech, single delegation, replay safety, and complete close output.")
    }
}
