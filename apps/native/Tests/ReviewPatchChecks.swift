import Foundation

@main struct ReviewPatchChecks {
    static func main() async throws {
        func read(_ text: String) throws -> ReviewPatch {
            try JSONDecoder().decode(ReviewPatch.self, from: JSONEncoder().encode(["patch": text]))
        }
        let patch = try read("""
        diff --git a/folder/first file.swift b/folder/first file.swift
        --- a/folder/first file.swift
        +++ b/folder/first file.swift
        @@ -1 +1,2 @@
        -old
        +++ b/not a file
        +👋
        diff --git a/other b/other
        --- a/other
        +++ /dev/null
        @@ -1 +0,0 @@
        -gone
        diff --git a/image b/image
        Binary files a/image and b/image differ
        """)
        precondition(patch.files.count == 3)
        precondition(patch.files[0].title == "folder/first file.swift" && patch.files[0].additions == 2)
        precondition(patch.files[0].deletions == 1 && patch.files[0].lines.last == "+👋")
        precondition(patch.files[1].title == "other" && patch.files[1].firstHunk == 10)
        precondition(patch.files[2].firstHunk == nil && patch.files[2].lines.count == 2)
        precondition(!patch.files.contains(where: \.incomplete))
        precondition(patch.files[0].lineNumber(at: 3) == nil && patch.files[0].lineNumber(at: 6) == 2)
        precondition(patch.files[1].lineNumber(at: 11) == 1)
        let hits = try await patch.files[1].matchingLines("GONE")
        precondition(hits == [11])
        let hunks = try read("@@ -12,2 +3,2 @@ start\r\n context\r\n-from\r\n+to\u{2028}line\r\n\\ No newline at end of file\r\n@@ -15,0 +19 @@\r\n+next\r\n")
        let file = hunks.files[0]
        precondition(!file.incomplete && file.numberDigits == 2)
        precondition(file.lines.indices.map { file.lineNumber(at: $0) } == [nil, 3, 13, 4, nil, nil, 19])
        for malformed in ["@@ -1 +1 @@\n-old", "@@ -1 +1 @@\n a\n+extra",
                          "@@ - +1 @@\n+text", "@@ -0,0 +\(Int.max),4 @@\n+text"] {
            let raw = try read(malformed).files[0]
            precondition(raw.incomplete && raw.lineNumber(at: 1) == nil && raw.lines.count > 1)
        }
        let empty = try read("")
        precondition(empty.files.isEmpty)
        for oversized in [String(repeating: "+a\n", count: 60_001), String(repeating: "x", count: 8193)] {
            do {
                _ = try read(oversized)
                preconditionFailure("Expected the phone to offer the original instead of a partial diff")
            } catch TotError.message { }
        }
        print("Phone review patches passed")
    }
}
