import Foundation

@main struct ReviewPatchChecks {
    static func main() throws {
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
