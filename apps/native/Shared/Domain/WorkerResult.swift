import Foundation

/// Only server-created worker facts receive result-card presentation.
struct WorkerResult {
    let title: String
    let result: String
    let failed: Bool
    let unreported: Bool

    init?(_ message: ChatMessage) {
        guard message.role == "assistant" else { return nil }
        let source = message.sourceID
        guard source.hasPrefix("tot-fact:"),
              source.range(of: #"^tot-fact:[a-f0-9]{40}$"#, options: .regularExpression) != nil,
              let match = message.text.firstMatch(of: /^\*\*(?:Sol's update|Worker update)\*\* · Run (completed|failed)(?: · ([^\n]+))?\n\n([\s\S]*)$/) else { return nil }
        failed = match.1 == "failed"
        title = match.2.map(String.init) ?? (failed ? "Worker problem" : "Worker result")
        let body = String(match.3).replacingOccurrences(of: #"_Reported by the worker\.\s*[^\n]*_\s*$"#, with: "", options: .regularExpression)
        result = String(body.components(separatedBy: "\n\n**Handoff**\n")[0])
            .replacingOccurrences(of: #"(?m)^>[ \t]?"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        unreported = !failed && result.count < 200 && !result.contains("\n") &&
            result.range(of: #"^(?:I'll|I’ll|I will|I'm going to|I’m going to|Let me|Going to|First,? I'll)\b"#, options: .regularExpression) != nil
    }

    func requestTitle(savedTitle: String?, project: String?) -> String {
        var name = savedTitle ?? title
        if let project, !project.isEmpty, name.hasPrefix(project + ": ") {
            name.removeFirst(project.count + 2)
        }
        if name.range(of: #"^(?:(?:Tot|Sol):\s*)?wait,?\s+what\s*[?!]?$"#, options: [.regularExpression, .caseInsensitive]) != nil {
            return "Project work"
        }
        return name
    }

    var compactPreview: String? {
        guard !unreported, result.count > 320,
              result.range(of: #"(?m)^\s*```tot-result\b"#, options: .regularExpression) == nil else { return nil }
        let firstParagraph = result.components(separatedBy: "\n\n").first ?? ""
        let lead = firstParagraph.replacingOccurrences(
            of: #"\s+(?:the (?:fix|change|work) (?:is|was) )?committed locally\b.*$"#,
            with: "",
            options: [.regularExpression, .caseInsensitive]
        ).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !lead.isEmpty else { return "The worker left a detailed report." }
        guard lead.count > 220 else { return lead }
        let plain = (try? AttributedString(markdown: lead, options: .init(interpretedSyntax: .inlineOnly)))
            .map { String($0.characters) } ?? lead
        guard plain.count > 220 else { return plain }
        let clipped = plain.prefix(219)
        let end = clipped.lastIndex(where: \.isWhitespace) ?? clipped.endIndex
        return clipped[..<end].trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }

    var status: String { failed ? "Needs attention" : unreported ? "No result" : "Finished" }
    var summary: String {
        unreported ? "The worker stopped before reporting a result." : String(result.split(separator: "\n").first ?? "")
    }
}
