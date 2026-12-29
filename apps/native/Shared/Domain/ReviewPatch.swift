import Foundation

/// Decoded off the main actor by BackendClient. All lines share the patch storage.
struct ReviewPatch: Decodable, Sendable {
    struct File: Identifiable, Sendable {
        let id: Int
        let title: String
        let lines: ArraySlice<Substring>
        let firstHunk: Int?
        let additions: Int
        let deletions: Int
        let incomplete: Bool
        let numberDigits: Int
        private let numbers: [Int]

        init(lines: ArraySlice<Substring>) {
            self.lines = lines
            id = lines.startIndex
            let hunk = lines.firstIndex { $0.hasPrefix("@@") }
            firstHunk = hunk
            let header = lines[..<(hunk ?? lines.endIndex)]
            let path = header.first { $0.hasPrefix("+++ b/") }?.dropFirst(6)
                ?? header.first { $0.hasPrefix("--- a/") }?.dropFirst(6)
                ?? header.first { $0.hasPrefix("rename to ") }?.dropFirst(10)
            // Quoted paths and binary files still have their exact Git header.
            title = String(path ?? header.first ?? "Raw patch")
            var plus = 0
            var minus = 0
            var current: Hunk?
            var invalid = false
            var positions: [Int] = []
            for line in lines[(hunk ?? lines.endIndex)...] {
                if line.hasPrefix("@@") {
                    if current?.finished == false { invalid = true }
                    current = Hunk(line)
                    if current == nil { invalid = true }
                    positions.append(0)
                    continue
                }
                if line == "\\ No newline at end of file" {
                    positions.append(0)
                    continue
                }
                if line.hasPrefix("+") { plus += 1 }
                if line.hasPrefix("-") { minus += 1 }
                let number = current?.consume(line.first)
                if number == nil { invalid = true }
                positions.append(number ?? 0)
            }
            additions = plus
            deletions = minus
            incomplete = invalid || current?.finished == false
            numbers = incomplete ? [] : positions
            numberDigits = String(numbers.max() ?? 0).count
        }

        /// Removed lines refer to the old file. Other code refers to the new file.
        func lineNumber(at index: Int) -> Int? {
            guard let firstHunk, index >= firstHunk, numbers.indices.contains(index - firstHunk) else { return nil }
            let number = numbers[index - firstHunk]
            return number == 0 ? nil : number
        }

        @concurrent func matchingLines(_ query: String) async throws -> [Int] {
            guard !query.isEmpty else { return [] }
            var results: [Int] = []
            for index in lines.indices {
                if index.isMultiple(of: 256) { try Task.checkCancellation() }
                if lines[index].range(of: query, options: [.caseInsensitive, .literal]) != nil {
                    results.append(index)
                }
            }
            return results
        }
    }

    private struct Hunk {
        var before: Range<Int>
        var after: Range<Int>
        var finished: Bool { before.isEmpty && after.isEmpty }

        init?(_ header: Substring) {
            let fields = header.split(separator: " ", maxSplits: 4)
            guard fields.count >= 4, fields[0] == "@@", fields[3] == "@@",
                  let old = Self.span(fields[1], sign: "-"),
                  let new = Self.span(fields[2], sign: "+") else { return nil }
            before = old
            after = new
        }

        private static func span(_ field: Substring, sign: Character) -> Range<Int>? {
            guard field.first == sign else { return nil }
            let parts = field.dropFirst().split(separator: ",", maxSplits: 1, omittingEmptySubsequences: false)
            guard let start = Int(parts[0]), start >= 0,
                  let count = parts.count == 1 ? 1 : Int(parts[1]), count >= 0,
                  start > 0 || count == 0, count <= Int.max - start else { return nil }
            return start..<(start + count)
        }

        mutating func consume(_ prefix: Character?) -> Int? {
            switch prefix {
            case "+": return after.popFirst()
            case "-": return before.popFirst()
            case " ":
                guard before.popFirst() != nil else { return nil }
                return after.popFirst()
            default: return nil
            }
        }
    }

    let files: [File]

    private enum CodingKeys: CodingKey { case patch }

    init(from decoder: Decoder) throws {
        let payload = try decoder.container(keyedBy: CodingKeys.self)
        let patch = try payload.decode(String.self, forKey: .patch)
        let large = TotError.message("This diff is too large for the phone. Open the pull request to review it.")
        guard patch.utf8.count <= 4 * 1024 * 1024 else { throw large }
        var lines = patch.split(maxSplits: 60_000, omittingEmptySubsequences: false) { $0 == "\n" || $0 == "\r\n" }
        if lines.last?.isEmpty == true { lines.removeLast() }
        guard lines.count <= 60_000 else { throw large }
        var sections = [File]()
        var start = 0
        for index in lines.indices {
            if index.isMultiple(of: 512) { try Task.checkCancellation() }
            guard lines[index].utf8.count <= 8192 else { throw large }
            if index > start, lines[index].hasPrefix("diff --git ") {
                sections.append(File(lines: lines[start..<index]))
                start = index
            }
        }
        if start < lines.count { sections.append(File(lines: lines[start...])) }
        files = sections
    }
}
