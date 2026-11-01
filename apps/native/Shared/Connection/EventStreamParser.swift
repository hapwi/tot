import Foundation

struct EventStreamParser {
    // AsyncBytes.lines omits empty lines, which are SSE's event boundaries. Read bytes instead.
    private var lineBytes: [UInt8] = []
    private var afterCR = false

    mutating func consume(_ byte: UInt8) throws -> (name: String, data: Data)? {
        if afterCR {
            afterCR = false
            if byte == 10 { return nil }
        }
        if byte == 10 || byte == 13 {
            afterCR = byte == 13
            let line = String(decoding: lineBytes, as: UTF8.self)
            lineBytes.removeAll(keepingCapacity: true)
            return try consume(line)
        }
        guard lineBytes.count < 2_000_000 else {
            throw TotError.message("The event line exceeded the safe size limit. Reconnecting…")
        }
        lineBytes.append(byte)
        return nil
    }

    private var name = "message"
    private var lines: [String] = []
    private var size = 0

    mutating func consume(_ line: String) throws -> (name: String, data: Data)? {
        if line.isEmpty {
            defer { name = "message"; lines = []; size = 0 }
            guard !lines.isEmpty else { return nil }
            return (name, Data(lines.joined(separator: "\n").utf8))
        }
        if line.hasPrefix("event:") { name = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces) }
        if line.hasPrefix("data:") {
            var value = String(line.dropFirst(5))
            if value.first == " " { value.removeFirst() }
            size += value.utf8.count
            guard size <= 2_000_000 else { throw TotError.message("The event exceeded the safe size limit. Reconnecting…") }
            lines.append(value)
        }
        return nil
    }
}
