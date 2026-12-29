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
            for line in lines[(hunk ?? lines.endIndex)...] {
                if line.hasPrefix("+") { plus += 1 }
                if line.hasPrefix("-") { minus += 1 }
            }
            additions = plus
            deletions = minus
        }
    }

    let files: [File]

    private enum CodingKeys: CodingKey { case patch }

    init(from decoder: Decoder) throws {
        let payload = try decoder.container(keyedBy: CodingKeys.self)
        let patch = try payload.decode(String.self, forKey: .patch)
        let large = TotError.message("This diff is too large for the phone. Open the pull request to review it.")
        guard patch.utf8.count <= 4 * 1024 * 1024 else { throw large }
        var lines = patch.split(maxSplits: 60_000, omittingEmptySubsequences: false, whereSeparator: \.isNewline)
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
