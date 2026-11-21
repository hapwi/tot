import Foundation

enum VoiceReply: Equatable {
    case message(String)
    case waiting
    case notice(String)

    static func speakable(_ markdown: String) -> String {
        let prose = markdown
            .replacingOccurrences(of: #"(?ms)^ {0,3}(?:```|~~~)[^\n]*\n.*?(?:^ {0,3}(?:```|~~~)[^\n]*(?:\n|$)|\z)"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"(?m)^ {0,3}(?:#{1,6} |[-*+] |\d+[.)] |(?:>\s*)+)"#, with: "", options: .regularExpression)
        let inline = try? AttributedString(markdown: prose, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        let plain = (inline.map { String($0.characters) } ?? prose)
            .replacingOccurrences(of: #"https?://\S+"#, with: "", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !plain.isEmpty else { return "My reply is in the thread." }

        // Live accepts 500 tokens per commentary update. A UTF-8 byte budget is safe across languages.
        let limit = 500
        guard plain.utf8.count > limit else { return plain }
        let suffix = "… The full reply is in the thread."
        var remaining = limit - suffix.utf8.count
        let prefix = plain.prefix { character in
            remaining -= String(character).utf8.count
            return remaining >= 0
        }
        let boundary = prefix.lastIndex(where: \.isWhitespace).map { prefix[..<$0] } ?? prefix
        return boundary + suffix
    }
}
