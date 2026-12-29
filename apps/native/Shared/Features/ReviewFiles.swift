import SwiftUI

extension ReviewPatch {
    static func path(for item: PhonePullRequest) -> String? {
        guard let head = item.headSha, !head.isEmpty, let base = item.baseSha, !base.isEmpty else { return nil }
        var parts = URLComponents()
        parts.path = "/api/workbench/github/pull-request/diff"
        parts.queryItems = [
            URLQueryItem(name: "projectId", value: item.ref.projectId),
            URLQueryItem(name: "forge", value: item.ref.host),
            URLQueryItem(name: "repository", value: item.ref.repository),
            URLQueryItem(name: "number", value: String(item.ref.number)),
            URLQueryItem(name: "head", value: head),
            URLQueryItem(name: "base", value: base)
        ]
        return parts.string
    }
}

struct ReviewFiles: View {
    let api: BackendClient
    let path: String
    let expected: Int
    let url: String
    @State private var patch: ReviewPatch?
    @State private var error: String?
    @State private var search = ""

    var body: some View {
        List {
            if let error {
                Text(error).foregroundStyle(.red)
                Button("Try again") { Task { await load() } }
            } else if let patch {
                if patch.files.count != expected {
                    Label("Received \(patch.files.count) of \(expected) expected files. Check the full pull request before deciding.",
                          systemImage: "exclamationmark.triangle")
                }
                let files = search.isEmpty ? patch.files : patch.files.filter { $0.title.localizedStandardContains(search) }
                ForEach(files) { file in
                    NavigationLink {
                        ReviewFileLines(file: file)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: file.title).font(.subheadline.monospaced())
                            if file.firstHunk != nil {
                                Text("+\(file.additions)  −\(file.deletions)").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                if files.isEmpty && !search.isEmpty { ContentUnavailableView.search(text: search) }
            } else {
                ProgressView("Loading changes…")
            }
            if let link = URL(string: url), link.scheme == "https" { Link("Open pull request", destination: link) }
        }
        .navigationTitle("Changed files")
        .searchable(text: $search, prompt: "Find a file")
        .task(id: path) { if patch == nil && error == nil { await load() } }
    }

    private func load() async {
        error = nil
        do {
            let next: ReviewPatch = try await api.get(path)
            if !Task.isCancelled { patch = next }
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }
}

private struct ReviewFileLines: View {
    let file: ReviewPatch.File

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(file.lines.indices, id: \.self) { index in
                    let line = file.lines[index]
                    Text(verbatim: line.isEmpty ? " " : String(line))
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 2)
                        .background(background(line, index))
                }
            }
        }
        .navigationTitle(file.title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func background(_ line: Substring, _ index: Int) -> Color {
        guard let first = file.firstHunk, index >= first else { return .secondary.opacity(0.08) }
        if line.hasPrefix("@@") { return .accentColor.opacity(0.13) }
        if line.hasPrefix("+") { return .green.opacity(0.16) }
        if line.hasPrefix("-") { return .red.opacity(0.16) }
        return .clear
    }
}
