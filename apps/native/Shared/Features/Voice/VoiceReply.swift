import Foundation
import NaturalLanguage

enum VoiceReply: Equatable {
    case message(String, awaitInput: Bool)
    case notice(String)

    static func excerpt(_ markdown: String) -> String {
        let prose = markdown
            .replacingOccurrences(of: #"(?ms)^ {0,3}(?:```|~~~)[^\n]*\n.*?(?:^ {0,3}(?:```|~~~)[^\n]*(?:\n|$)|\z)"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"(?m)^ {0,3}(?:#{1,6} |[-*+] |\d+[.)] |(?:>\s*)+)"#, with: "", options: .regularExpression)
        let inline = try? AttributedString(markdown: prose, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        let plain = (inline.map { String($0.characters) } ?? prose)
            .replacingOccurrences(of: #"https?://\S+"#, with: "", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !plain.isEmpty else { return "My reply is in the thread." }

        let tokenizer = NLTokenizer(unit: .sentence)
        tokenizer.string = plain
        let limit = 350
        var excerpt = ""
        var count = 0
        tokenizer.enumerateTokens(in: plain.startIndex..<plain.endIndex) { range, _ in
            let sentence = String(plain[range]).trimmingCharacters(in: .whitespacesAndNewlines)
            let next = excerpt.isEmpty ? sentence : excerpt + " " + sentence
            guard count < 2, next.count <= limit else { return false }
            excerpt = next
            count += 1
            return true
        }
        if excerpt == plain { return excerpt }
        if excerpt.isEmpty {
            let prefix = plain.prefix(limit)
            excerpt = prefix.lastIndex(where: \.isWhitespace).map { String(prefix[..<$0]) } ?? ""
            if excerpt.isEmpty { return "My reply is in the thread." }
            excerpt += "…"
        }
        return excerpt + " The rest is in the thread."
    }
}
