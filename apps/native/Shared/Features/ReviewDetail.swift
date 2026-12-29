import SwiftUI

struct ReviewDetail: View {
    let api: BackendClient
    let ref: PhonePullRequest.Reference
    @State private var detail: PhonePullRequest?
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false
    @State private var confirming = false
    @State private var compose: String?
    @State private var note = ""
    @State private var comment = true
    @State private var proof: Photo?

    var body: some View {
        List {
            if let notice { Text(notice) }
            if let error { Text(error).foregroundStyle(.red) }
            if let item = detail {
                Section {
                    Text(item.title).font(.title3.bold())
                    if let url = URL(string: item.url), url.scheme == "https" {
                        Link(item.subtitle, destination: url)
                    }
                    if let author = item.author { LabeledContent("Author", value: author) }
                    if let head = item.headBranch, let base = item.baseBranch {
                        Text("\(head) → \(base)").font(.subheadline.monospaced()).textSelection(.enabled)
                    }
                    if let files = item.changedFiles, files > 0 {
                        let counts = "+\(item.additions ?? 0)  −\(item.deletions ?? 0)"
                        if let path = ReviewPatch.path(for: item) {
                            NavigationLink {
                                ReviewFiles(api: api, path: path, expected: files, url: item.url)
                                    .id(path)
                            } label: {
                                LabeledContent("Changed files (\(files))", value: counts)
                            }
                        } else {
                            LabeledContent("Changed files (\(files))", value: counts)
                        }
                    }
                    if let title = item.task?.title { LabeledContent("Task", value: title) }
                }
                if let feedback = item.decision?.feedback { Section("Feedback") { Text(feedback) } }
                if let body = item.body, !body.isEmpty { Section("Description") { MarkdownView(text: body) } }
                if let files = item.proof, !files.isEmpty {
                    Section("Proof") {
                        ForEach(files) { file in
                            Button(file.name, systemImage: "paperclip") { proof = file.photo }
                        }
                    }
                }
                if let checks = item.allChecks, !checks.isEmpty {
                    Section("Checks") {
                        ForEach(checks.indices, id: \.self) { index in
                            let check = checks[index]
                            VStack(alignment: .leading, spacing: 4) {
                                if let link = check.url.flatMap(URL.init(string:)), link.scheme == "https" {
                                    Link(check.name, destination: link)
                                } else { Text(check.name) }
                                Text([check.status.capitalized, check.description].compactMap { $0 }.joined(separator: " · "))
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                ForEach(item.blockers.indices, id: \.self) { index in
                    Label(item.blockers[index].text, systemImage: "exclamationmark.triangle")
                }
                actions(item)
            }
        }
        .navigationTitle("#\(ref.number)")
        .overlay { if busy || (detail == nil && error == nil) { ProgressView() } }
        .task { await load() }
        .refreshable { await load() }
        .sheet(item: $proof) { photo in NavigationStack { AttachmentViewer(photo: photo) } }
    }

    @ViewBuilder private func actions(_ item: PhonePullRequest) -> some View {
        let retry = item.status == "changes-requested"
        if item.ref.host == "source.tanstack.com" {
            if let url = URL(string: item.url), url.scheme == "https", url.host == item.ref.host {
                Section {
                    Link("Open on Source", destination: url)
                } footer: {
                    Text("Use Source to comment, request changes or merge.")
                }
            }
        } else if item.state == "open" && (item.isDraft != true || retry) {
            Section("Review") {
                if let compose {
                    TextField(compose == "reject" ? "Changes needed" : "What should the proof show?", text: $note, axis: .vertical)
                        .lineLimit(3...8)
                    if compose == "reject" { Toggle("Also comment on the pull request", isOn: $comment) }
                    Button("Send") { perform(compose, item) }
                        .disabled(compose == "reject" && note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    Button("Cancel", role: .cancel) { self.compose = nil }
                } else {
                    if api.record.scopes.contains("approvals:answer"), item.headSha != nil {
                        if retry {
                            Button(item.isDraft == true ? "Clear request" : "Back to review") { perform("reopen", item) }
                        } else if item.canMerge == true && item.mergeability != "conflicting" && item.status != "merging" {
                            Button("Approve and merge") { confirming = true }
                                .confirmationDialog("Merge \(item.subtitle) into \(item.baseBranch ?? "the base branch")?",
                                                    isPresented: $confirming, titleVisibility: .visible) {
                                    if item.checks.failed > 0 {
                                        Button("Merge despite \(item.checks.failed) failing checks", role: .destructive) { perform("approve", item) }
                                    } else {
                                        Button("Merge when ready") { perform("approve", item) }
                                    }
                                }
                        }
                        Button(retry ? "Retry changes" : "Request changes") {
                            note = retry ? item.decision?.feedback ?? "" : ""
                            comment = note.isEmpty
                            compose = "reject"
                        }
                    }
                    if api.record.scopes.contains("chat:write") {
                        Button("Ask for proof") { note = ""; compose = "proof" }
                    }
                }
            }.disabled(busy)
        }
    }

    private func load() async {
        guard !busy, compose == nil, !confirming else { return }
        busy = true
        defer { busy = false }
        do {
            let result: PhonePullRequest = try await api.postResult("/api/review", ["action":"read", "ref":ref.payload])
            guard result.ref == ref else { throw TotError.message("The pull request changed.") }
            detail = result
            error = nil
        } catch { self.error = error.localizedDescription }
    }

    private func perform(_ action: String, _ item: PhonePullRequest) {
        guard !busy else { return }
        busy = true
        Task {
            do {
                var body: [String: Any] = ["action":action, "ref":ref.payload]
                if let sha = item.headSha { body["headSha"] = sha }
                if action == "approve" { body["override"] = item.checks.failed > 0 }
                if action == "reject" { body["feedback"] = note; body["comment"] = comment }
                if action == "proof" { body["note"] = note }
                try await api.post("/api/review", body)
                compose = nil
                notice = action == "proof" ? "Proof requested." : "Review updated."
                busy = false
                detail = nil
                await load()
            } catch {
                busy = false
                self.error = error.localizedDescription
            }
        }
    }
}
