import Foundation

struct AgentTerminal: Decodable, Identifiable, Sendable {
    let terminalId, threadId, name, owner, status: String
    let project, runRef: String?
    let exitCode: Int?
    var id: String { runRef ?? terminalId }
    var active: Bool { status == "running" || status == "starting" }

    var stopRequest: [String: String] {
        var body = ["threadId": threadId, "terminalId": terminalId]
        body["runRef"] = runRef
        return body
    }

    var outputPath: String? {
        var url = URLComponents()
        url.path = "/api/terminals"
        url.queryItems = [URLQueryItem(name: "threadId", value: threadId),
                          URLQueryItem(name: "terminalId", value: terminalId)]
        if let runRef { url.queryItems?.append(URLQueryItem(name: "runRef", value: runRef)) }
        url.percentEncodedQuery = url.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return url.string
    }
}

struct AgentTerminalOutput: Decodable, Sendable {
    let status, output: String
    let exitCode: Int?

    func lines(matching query: String) -> String {
        let filter = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !filter.isEmpty else { return output }
        return output.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
            .filter { $0.localizedStandardContains(filter) }.joined(separator: "\n")
    }
}
