import Foundation

/// Paces one streaming reply so its text flows at a steady speed instead of landing in batches.
///
/// Every frame the reveal moves toward the text that has arrived, at a speed fitted to how often
/// batches come, so one batch has flowed in about when the next lands. It never passes text that
/// has arrived, stops at word ends, and holds back a bare list, heading, quote or fence marker or
/// an unfinished table row. When the reply ends, the rest keeps flowing at the reply's speed. Offsets
/// are UTF-16, as `NSString` counts them.
///
/// The desktop's pacer (`apps/rune/src/stream_reveal.rs`) works the same way. Both adapt
/// OpenCode Rune's Adaptive Drip (MIT, Copyright (c) 2026 Anomaly).
final class StreamPacer {
    static let frame: TimeInterval = 1.0 / 60.0
    /// How long a newly shown stretch takes to fade in.
    static let fade: TimeInterval = 0.18
    private static let lagRange: ClosedRange<Double> = 0.055...0.6
    private static let rateFloor = 60.0
    private static let speedUp = 0.035
    private static let slowDown = 0.11
    /// How long a finished reply's held-back text takes to flow in: a few frames, never a wait.
    private static let drain = 0.09
    private static let stall = 0.25
    private static let firstSight = 256

    private enum Phase: Equatable { case streaming, draining(start: TimeInterval, from: Int, length: TimeInterval) }

    private var phase = Phase.streaming
    private var cursor: Double
    private var rate = 120.0
    private var arrived: Int
    private var lastArrival: TimeInterval
    private var gap = 0.25
    private var lastTick: TimeInterval
    /// UTF-16 length shown now.
    private(set) var shown: Int
    /// When each newly shown stretch began to show, for its fade: (start offset, time).
    private(set) var reveals: [(start: Int, at: TimeInterval)] = []

    /// A reply first seen with little text reveals from its start; a long one already has a
    /// screenful waiting and shows at once.
    init(text: String, now: TimeInterval) {
        let length = (text as NSString).length
        let start = length <= Self.firstSight ? 0 : length
        cursor = Double(start)
        arrived = length
        lastArrival = now
        lastTick = now
        shown = start
    }

    var behind: Bool { shown < arrived }

    /// Whether `text` holds more than shows, so frames are still needed.
    func behind(_ text: String) -> Bool { shown < (text as NSString).length }

    /// The latest text (including its final fade) has not finished appearing.
    func revealPending(_ text: String, now: TimeInterval) -> Bool {
        behind(text) || reveals.last.map { now < $0.at + Self.fade } == true
    }

    /// True once a finished reply shows in full.
    func done(live: Bool) -> Bool { !live && !behind }

    /// Moves the reveal toward `text` at `now`. Returns the UTF-16 length to show.
    @discardableResult
    func step(_ text: String, live: Bool, now: TimeInterval) -> Int {
        let ns = text as NSString
        let length = ns.length
        let before = shown
        let wasBehind = behind || cursor < Double(arrived)
        if length < arrived || (wasBehind && now - lastTick > Self.stall) {
            cursor = Double(length); shown = length; arrived = length
            lastArrival = now; lastTick = now
            reveals.removeAll()
            return shown
        }
        if length > arrived {
            let since = min(max(now - lastArrival, 0.012), 1.0)
            gap = gap * 0.7 + since * 0.3
            lastArrival = now
            arrived = length
        }
        switch (phase, live) {
        case (_, true): phase = .streaming
        case (.streaming, false):
            let backlog = Double(max(0, length - shown))
            phase = .draining(start: now, from: shown, length: backlog > 0 ? Self.drain : Self.frame)
        default: break
        }
        // A caught-up reveal sleeps between batches; it resumes one frame's step, not the pause.
        let dt = wasBehind ? min(max(now - lastTick, 0), 0.1) : Self.frame
        lastTick = now
        let target: Int
        switch phase {
        case .streaming:
            let backlog = max(0, Double(length) - cursor)
            if backlog > 0 {
                let lag = min(max(gap * 1.15, Self.lagRange.lowerBound), Self.lagRange.upperBound)
                let wanted = max(backlog / lag, Self.rateFloor)
                let ease = wanted > rate ? Self.speedUp : Self.slowDown
                rate += (wanted - rate) * (1 - exp(-dt / ease))
                cursor = min(cursor + rate * dt, Double(length))
            }
            target = Int(cursor)
        case .draining(let start, let from, let span):
            let progress = min(max((now - start) / span, 0), 1)
            cursor = min(max(Double(from) + Double(length - from) * progress, cursor), Double(length))
            target = progress >= 1 ? length : Int(cursor)
        }
        if case .draining = phase, target >= length { shown = length } else { shown = max(Self.snap(text, target), min(shown, length)) }
        if shown > before {
            reveals.append((before, now))
            reveals.removeAll { now - $0.at > Self.fade }
        }
        return shown
    }

    /// Opacity of the character at UTF-16 `offset`: words shown in the last `fade` seconds are
    /// still fading in.
    func opacity(at offset: Int, now: TimeInterval) -> Double {
        guard let reveal = reveals.last(where: { $0.start <= offset }) else { return 1 }
        return min(max((now - reveal.at) / Self.fade, 0), 1)
    }

    /// Moves `n` back to a clean stop: a whole character, the end of a nearby word, and never just
    /// after a bare block marker or inside an unfinished table row.
    static func snap(_ text: String, _ n: Int) -> Int {
        let ns = text as NSString
        var n = n
        if n >= ns.length { return ns.length }
        if n > 0 { n = ns.rangeOfComposedCharacterSequence(at: n).location }
        var word = n
        let stops = CharacterSet(charactersIn: " \n\t.,!?;:)]")
        while word > 0, n - word < 16 {
            if let scalar = Unicode.Scalar(ns.character(at: word - 1)), stops.contains(scalar) { break }
            word -= 1
        }
        if word > 0, n - word < 16 { n = word }
        while true {
            var trimmed = ns.substring(to: n)
            while trimmed.hasSuffix(" ") || trimmed.hasSuffix("\t") { trimmed.removeLast() }
            let tns = trimmed as NSString
            let newline = tns.range(of: "\n", options: .backwards)
            let start = newline.location == NSNotFound ? 0 : newline.location + 1
            let line = tns.substring(from: start).trimmingCharacters(in: .whitespaces)
            // Rows reveal one at a time: only the row being cut is held back, and a header row
            // waits for its separator and first row so it never shows as a line of pipes.
            let rest = ns.substring(from: tns.length).drop { $0 == " " || $0 == "\t" }
            let complete = rest.hasPrefix("\n")
            let row = line.hasPrefix("|") && line.utf16.count < 280
            let before = start > 0 ? tns.substring(to: start - 1) : ""
            let above = (before.components(separatedBy: "\n").last ?? "").trimmingCharacters(in: .whitespaces)
            let heldRow = row && (!complete || !above.hasPrefix("|"))
            if start > 0, bareMarker(line) || heldRow {
                n = start - 1
                continue
            }
            if start == 0, (!line.isEmpty && bareMarker(line)) || row { return 0 }
            return n
        }
    }

    private static func bareMarker(_ line: String) -> Bool {
        if line.isEmpty || line.allSatisfy({ $0 == "#" }) { return true }
        if ["-", "*", "+", ">", "|", "---", "***", "___"].contains(line) { return true }
        var number = Substring(line)
        if number.hasSuffix(".") || number.hasSuffix(")") { number.removeLast() }
        if !number.isEmpty, number.count <= 4, number.allSatisfy(\.isASCII), number.allSatisfy(\.isNumber) { return true }
        if line.hasPrefix("|"), line.allSatisfy({ "|-: ".contains($0) }) { return true }
        return (line.hasPrefix("```") || line.hasPrefix("~~~")) && !line.contains(" ")
    }
}
