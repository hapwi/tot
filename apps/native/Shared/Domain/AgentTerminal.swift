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

    func inputRequest(kind: String, value: String) -> [String: String]? {
        guard active, let runRef, !runRef.isEmpty else { return nil }
        if kind == "key" {
            guard ["enter", "tab", "escape", "interrupt", "up", "down", "left", "right", "backspace"].contains(value)
            else { return nil }
        } else {
            guard kind == "line" || kind == "text", !value.isEmpty, value.utf8.count <= 2_048,
                  !value.utf8.contains(where: { $0 < 32 || $0 == 127 }) else { return nil }
        }
        return ["terminalId": terminalId, "threadId": threadId, "runRef": runRef,
                "kind": kind, "value": value, "clientRequestId": UUID().uuidString]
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
