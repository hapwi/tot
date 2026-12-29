import Foundation

@main struct TerminalOutputChecks {
    static func main() throws {
        let json = #"{"threadId":"a+b","terminalId":"a & b ?/💡","name":"Build","status":"running","owner":"Project","runRef":"new"}"#
        let row = try JSONDecoder().decode(AgentTerminal.self, from: Data(json.utf8))
        let query = URLComponents(string: row.outputPath!)!
        precondition(query.path == "/api/terminals" && !query.percentEncodedQuery!.contains("+"))
        precondition(Dictionary(uniqueKeysWithValues: query.queryItems!.map { ($0.name, $0.value!) }) == row.stopRequest)
        precondition(row.active && row.id == "new" && row.stopRequest["terminalId"] == row.terminalId)
        let previous = try JSONDecoder().decode(AgentTerminal.self, from: Data(json.replacingOccurrences(of: "new", with: "prior").utf8))
        precondition(previous.id != row.id && previous.terminalId == row.terminalId)
        let legacy = try JSONDecoder().decode(AgentTerminal.self, from: Data(json.replacingOccurrences(of: #","runRef":"new""#, with: "").utf8))
        precondition(legacy.id == row.terminalId && legacy.stopRequest["runRef"] == nil)
        let response = AgentTerminalOutput(status: "running", output: "start\r\nBuild A\n\nBUILD B\nend", exitCode: nil)
        precondition(response.lines(matching: " build ") == "Build A\nBUILD B")
        precondition(response.lines(matching: "") == response.output)
        precondition(response.lines(matching: "miss").isEmpty)
        print("Terminal output checks passed")
    }
}
