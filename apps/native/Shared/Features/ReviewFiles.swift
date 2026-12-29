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
    @State private var attempt = 0

    var body: some View {
        List {
            if let error {
                Text(error).foregroundStyle(.red)
                Button("Try again") { attempt += 1 }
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
                            if file.incomplete {
                                Label("Check original diff", systemImage: "exclamationmark.triangle").font(.caption)
                            } else if file.firstHunk != nil {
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
        .task(id: attempt) { if patch == nil { await load() } }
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
    @ScaledMetric(relativeTo: .caption) private var digitWidth: CGFloat = 8
    @State private var query = ""
    @State private var matches: [Int]?
    @State private var selection = 0

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if file.incomplete {
                        Label("This diff may be incomplete. Check the original pull request before deciding.",
                              systemImage: "exclamationmark.triangle")
                            .font(.callout)
                            .padding()
                    }
                    ForEach(file.lines.indices, id: \.self) { index in
                        codeRow(index)
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                if !query.isEmpty { searchControls(proxy) }
            }
            .task(id: query) {
                matches = nil
                selection = 0
                guard !query.isEmpty else { return }
                do {
                    try await Task.sleep(for: .milliseconds(150))
                    let indices = try await file.matchingLines(query)
                    try Task.checkCancellation()
                    matches = indices
                    if let first = indices.first { proxy.scrollTo(first, anchor: .center) }
                } catch {
                    // A new query or leaving the file cancels the previous search.
                }
            }
        }
        .navigationTitle(file.title)
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Find in this diff")
    }

    private func codeRow(_ index: Int) -> some View {
        let line = file.lines[index]
        let selected = matches.flatMap { $0.indices.contains(selection) ? $0[selection] : nil } == index
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let number = file.lineNumber(at: index) {
                Text(verbatim: String(number))
                    .foregroundStyle(.secondary)
                    .frame(width: digitWidth * CGFloat(file.numberDigits), alignment: .trailing)
                    .accessibilityLabel(line.hasPrefix("-") ? "Original line \(number)" : "Line \(number)")
            }
            Text(verbatim: line.isEmpty ? " " : String(line))
                .textSelection(.enabled)
        }
        .font(.caption.monospaced())
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 2)
        .background(background(line, index))
        .overlay { if selected { Rectangle().strokeBorder(Color.accentColor, lineWidth: 2) } }
    }

    private func searchControls(_ proxy: ScrollViewProxy) -> some View {
        HStack {
            if let matches, !matches.isEmpty {
                Text("\(selection + 1) of \(matches.count)").monospacedDigit()
                Spacer()
                Button("Previous match", systemImage: "chevron.up") {
                    selection = (selection + matches.count - 1) % matches.count
                    proxy.scrollTo(matches[selection], anchor: .center)
                }
                Button("Next match", systemImage: "chevron.down") {
                    selection = (selection + 1) % matches.count
                    proxy.scrollTo(matches[selection], anchor: .center)
                }
            } else if matches == nil {
                ProgressView("Finding matches…")
            } else {
                Text("No matching lines")
            }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.bordered)
        .padding(.horizontal)
        .frame(maxWidth: .infinity, minHeight: 48)
        .background(.bar)
    }

    private func background(_ line: Substring, _ index: Int) -> Color {
        guard let first = file.firstHunk, index >= first else { return .secondary.opacity(0.08) }
        if line.hasPrefix("@@") { return .accentColor.opacity(0.13) }
        if line.hasPrefix("+") { return .green.opacity(0.16) }
        if line.hasPrefix("-") { return .red.opacity(0.16) }
        return .clear
    }
}
