import Foundation

@main
enum StreamPacerChecks {
    static func check(_ condition: Bool, _ message: String = "", line: Int = #line) {
        if !condition { print("FAILED line \(line): \(message)"); exit(1) }
    }

    static func main() {
        // Three uneven batches flow in through many small, never-shrinking steps.
        let batches = [
            "Launch plan, step one: freeze the branch, write the checklist and tag the build. ",
            "Launch plan, step one: freeze the branch, write the checklist and tag the build. Then run the smoke tests on staging and post the results in the channel before lunch. ",
            "Launch plan, step one: freeze the branch, write the checklist and tag the build. Then run the smoke tests on staging and post the results in the channel before lunch. Finally, write the rollback note, flip the flag at noon and watch the error rate for an hour.",
        ]
        var now = 0.0
        let pacer = StreamPacer(text: batches[0], now: now)
        var samples: [Int] = []
        for text in batches {
            for _ in 0..<24 {
                samples.append(pacer.step(text, live: true, now: now))
                check(samples.last! <= (text as NSString).length, "never passes arrived text")
                now += StreamPacer.frame
            }
        }
        for _ in 0..<40 {
            samples.append(pacer.step(batches[2], live: false, now: now))
            now += StreamPacer.frame
        }
        check(zip(samples, samples.dropFirst()).allSatisfy { $0 <= $1 }, "monotonic: \(samples)")
        check(Set(samples).count >= 20, "many lengths: \(samples)")
        check(zip(samples, samples.dropFirst()).map { $1 - $0 }.max()! < 60, "no batch-sized jump: \(samples)")
        check(samples.last! == (batches[2] as NSString).length, "ends in full")
        check(pacer.done(live: false))

        // Newly shown words fade in, then settle.
        let fresh = StreamPacer(text: "Hello", now: 0)
        fresh.step("Hello there, friend", live: true, now: 0.1)
        check(fresh.opacity(at: fresh.shown - 1, now: 0.1) < 1, "a new word starts faded")
        check(fresh.opacity(at: fresh.shown - 1, now: 0.5) == 1, "and settles")

        // The final wire batch is not visually settled, even after the last character is scheduled.
        let output = StreamPacer(text: "I prepared", now: 0)
        output.step("I prepared", live: true, now: StreamPacer.frame)
        let final = "I prepared the new attachment. It is ready to download."
        let finishedAt = 2 * StreamPacer.frame
        output.step(final, live: false, now: finishedAt)
        check(output.revealPending(final, now: finishedAt), "wire completion does not release attachments")
        let visibleAt = finishedAt + 0.1
        output.step(final, live: false, now: visibleAt)
        check(output.done(live: false), "the final text has landed")
        check(output.revealPending(final, now: visibleAt), "the last stretch is still fading")
        check(!output.revealPending(final, now: visibleAt + StreamPacer.fade + 0.01),
              "attachments can appear once the final text is readable")
        check(!StreamPacer(text: "", now: 0).revealPending("", now: 0),
              "a finalized attachment-only reply has no text to wait for")

        // Stops hold back bare markers and open table rows, and land on word ends.
        check(StreamPacer.snap("Intro\n- item", 8) == 5)
        check(StreamPacer.snap("Intro\n| a | b |\n", 12) == 5)
        let table = "Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\nDone" as NSString
        let cut = { (at: String) in table.substring(to: StreamPacer.snap(table as String, table.range(of: at).location)) }
        check(cut("|---") == "Intro")
        check(cut("| 3") == "Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |")
        check(cut(" 4 |") == "Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |")
        check(StreamPacer.snap("Intro\n1. one", 8) == 5)
        check(StreamPacer.snap("Hello wonderful world", 12) == 6)
        print("stream pacer checks passed: \(samples.count) frames")
    }
}
