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

        let delegated = transcript.candidate(at: 1_800)!
        precondition(delegated.turn.text == "Check the draft pull request.")
        var beforeDelegation = transcript
        precondition(beforeDelegation.takePreceding(delegated).map(\.turn.text) == ["Hello again.", "Hello there."])
        precondition(transcript.take(delegated.turn.id)?.turn.id == delegated.turn.id)
        precondition(transcript.candidate(at: 1_800) == nil, "An earlier casual turn must not be dispatched on replay.")

        let whileListening = transcript.takeReady(now: now + .seconds(5), force: false, listening: true,
                                                  speaking: false, awaitingDelegation: false)
        precondition(whileListening.isEmpty)
        let ready = transcript.takeReady(now: now + .seconds(5), force: false, listening: false,
                                         speaking: false, awaitingDelegation: false)
        precondition(ready.map(\.turn.role) == [.user, .assistant])
        precondition(ready.map(\.turn.text) == ["Hello again.", "Hello there."])

        let longReply = String(repeating: "The explanation continues. ", count: 600) + "Final words."
        _ = transcript.append(id: "a2", role: .assistant, text: longReply, start: 2_000, end: 60_000, commentary: false, now: now)
        let closing = transcript.takeReady(now: now, force: true, listening: false,
                                           speaking: true, awaitingDelegation: true)
        precondition(closing.map(\.turn.text) == [longReply], "Close must retain the entire buffered reply.")
        let repeatedClose = transcript.takeReady(now: now, force: true, listening: false,
                                                 speaking: false, awaitingDelegation: false)
        precondition(repeatedClose.isEmpty)
        print("Live Voice preserves overlapping speech, single delegation, replay safety, and complete close output.")
    }
}
