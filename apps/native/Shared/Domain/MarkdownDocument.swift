import Foundation

/// Block structure for native layout; inline emphasis, links and code use AttributedString.
struct MarkdownDocument {
    struct Block: Identifiable, Equatable {
        let id: Int
        let kind: Kind
    }
    indirect enum Kind: Equatable {
        case paragraph(String), heading(Int, String), quote([Block]), code(String, String)
        case list([String]), divider
    }
    let blocks: [Block]

    init(_ source: String) {
        let lines = source.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var result: [Block] = []
        var index = 0
        func add(_ kind: Kind, at id: Int) { result.append(Block(id: id, kind: kind)) }
        while index < lines.count {
            let start = index
            let line = lines[index].trimmingCharacters(in: .whitespaces)
            if line.isEmpty { index += 1; continue }
            if let fence = Self.fence(line) {
                let language = String(line.dropFirst(fence.count)).trimmingCharacters(in: .whitespaces)
                index += 1
                var code: [String] = []
                while index < lines.count {
                    let candidate = lines[index].trimmingCharacters(in: .whitespaces)
                    if candidate.hasPrefix(fence), candidate.dropFirst(fence.count).allSatisfy({ $0 == fence.first! }) {
                        index += 1; break
                    }
                    code.append(lines[index]); index += 1
                }
                add(.code(language, code.joined(separator: "\n")), at: start)
            } else if line.hasPrefix(">") {
                var quote: [String] = []
                while index < lines.count {
                    let value = lines[index].trimmingCharacters(in: .whitespaces)
                    guard value.hasPrefix(">") else { break }
                    var text = String(value.dropFirst())
                    if text.first == " " { text.removeFirst() }
                    quote.append(text); index += 1
                }
                add(.quote(Self(quote.joined(separator: "\n")).blocks), at: start)
            } else if ["---", "***", "___"].contains(line) {
                add(.divider, at: start); index += 1
            } else if let heading = Self.heading(line) {
                add(.heading(heading.0, heading.1), at: start); index += 1
            } else if Self.listItem(line) != nil {
                var items: [String] = []
                while index < lines.count, let item = Self.listItem(lines[index].trimmingCharacters(in: .whitespaces)) {
                    items.append(item); index += 1
                }
                add(.list(items), at: start)
            } else {
                var paragraph = [lines[index]]; index += 1
                while index < lines.count {
                    let next = lines[index].trimmingCharacters(in: .whitespaces)
                    if next.isEmpty || next.hasPrefix(">") || Self.fence(next) != nil || Self.heading(next) != nil || Self.listItem(next) != nil || ["---", "***", "___"].contains(next) { break }
                    paragraph.append(lines[index]); index += 1
                }
                add(.paragraph(paragraph.joined(separator: "\n")), at: start)
            }
        }
        blocks = result
    }

    private static func fence(_ line: String) -> String? {
        guard let first = line.first, first == "`" || first == "~" else { return nil }
        let prefix = line.prefix { $0 == first }
        return prefix.count >= 3 ? String(prefix) : nil
    }
    private static func heading(_ line: String) -> (Int, String)? {
        let marks = line.prefix { $0 == "#" }
        guard (1...6).contains(marks.count), line.dropFirst(marks.count).first == " " else { return nil }
        return (marks.count, String(line.dropFirst(marks.count + 1)))
    }
    private static func listItem(_ line: String) -> String? {
        if ["- ", "* ", "+ "].contains(where: line.hasPrefix) { return "• " + String(line.dropFirst(2)) }
        let digits = line.prefix { $0.isNumber }
        let suffix = line.dropFirst(digits.count)
        if !digits.isEmpty && (suffix.hasPrefix(". ") || suffix.hasPrefix(") ")) { return line }
        return nil
    }
}
