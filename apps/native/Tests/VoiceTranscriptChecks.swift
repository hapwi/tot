import Foundation

@main struct VoiceTranscriptChecks {
    static func main() {
        var input = VoiceInputTurns()
        input.commit("first")
        input.commit("second")
        input.commit("second")
        precondition(input.finish("second", text: " Follow-up 😀 ")?.isEmpty == true)
        let ready = input.finish("first", text: "First request")!
        precondition(ready.map(\.text) == ["First request", "Follow-up 😀"])
        precondition(Set(ready.map(\.id)).count == 2)
        precondition(input.finish("first", text: "Replayed") == nil)
        input.commit("first")
        precondition(input.finish("first", text: "Replayed again") == nil)
        input.commit("failed")
        input.commit("next")
        precondition(input.finish("next", text: "Still here")?.isEmpty == true)
        precondition(input.finish("failed", text: "")?.map(\.text) == ["Still here"])

        let rejected = UUID(), valid = UUID()
        let durableQueue = [rejected, valid]
        var drain = VoiceDeliveryDrain()
        precondition(drain.failed(rejected, httpStatus: 400) == .skipTurn)
        precondition(durableQueue.first(where: drain.canAttempt) == valid)
        precondition(drain.failed(valid, httpStatus: 503) == .retry && drain.canAttempt(valid))
        precondition(VoiceDeliveryDrain().canAttempt(rejected))
        for status in [401, 403] {
            var authDrain = VoiceDeliveryDrain()
            precondition(authDrain.failed(rejected, httpStatus: status) == .stopQueue)
            precondition(durableQueue.first(where: authDrain.canAttempt) == nil)
        }

        let spoken = VoiceReply.speakable(String(repeating: "😀", count: 600))
        precondition(spoken.utf8.count <= 500 && spoken.contains("😀") && !spoken.contains("�"))
        print("Voice final turns preserve ordering, reject replays, and recover failed transcripts.")
    }
}
