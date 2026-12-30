import SwiftUI

struct PhonePullRequest: Decodable, Sendable, Identifiable {
    struct Reference: Decodable, Hashable, Sendable {
        let projectId, host, repository: String
        let number: Int
        var payload: [String: Any] {
            ["projectId": projectId, "host": host, "repository": repository, "number": number]
        }
    }
    struct Counts: Decodable, Sendable {
        let passed, failed, pending, total: Int

        var label: String {
            if failed > 0 { return "\(failed) failing" }
            if pending > 0 { return "\(pending) running" }
            return "\(passed)/\(total) passed"
        }

        var symbol: String {
            if failed > 0 { return "exclamationmark.circle" }
            return pending > 0 ? "clock" : "checkmark.circle"
        }
    }
    struct Check: Decodable, Sendable { let name, status: String; let url, description: String? }
    struct Blocker: Decodable, Sendable { let text: String }
    struct Decision: Decodable, Sendable { let feedback: String? }
    struct Named: Decodable, Sendable { let title: String? }
    struct Proof: Decodable, Sendable, Identifiable {
        let id, name, mimeType, type: String
        let sizeBytes: Int
        var photo: Photo {
            var parts = URLComponents()
            parts.path = "/api/review/proof"
            parts.queryItems = [URLQueryItem(name: "id", value: id)]
            return Photo(id: id, type: type, name: name, mimeType: mimeType, sizeBytes: sizeBytes, url: parts.string ?? "")
        }
    }
    let ref: Reference
    var id: Reference { ref }
    let title, status, state, url: String
    let project: Named
    let task: Named?
    let body, headSha, baseSha, headBranch, baseBranch, author, mergeability: String?
    let canMerge, isDraft: Bool?
    let additions, deletions, changedFiles, proofCount: Int?
    let checks: Counts
    let decision: Decision?
    let allChecks: [Check]?
    let blockers: [Blocker]
    let proof: [Proof]?
    var subtitle: String {
        let name = "\(project.title ?? ref.repository) #\(ref.number)"
        return ref.host == "source.tanstack.com" ? "\(name) · Source" : name
    }
}

struct NativeReview: View {
    private struct Queue: Decodable, Sendable {
        struct Problem: Decodable, Sendable { let title, message: String }
        let items: [PhonePullRequest]
        let errors: [Problem]
    }
    private enum Filter: String, CaseIterable {
        case review = "To review", changes = "Sent back", merging = "Merging", done = "Done"
        var statuses: [String] {
            switch self {
            case .review: ["needs-review", "updated"]
            case .changes: ["changes-requested"]
            case .merging: ["merging"]
            case .done: ["closed", "merged"]
            }
        }
    }
    let api: BackendClient
    @Environment(\.scenePhase) private var scene
    @State private var filter = Filter.review
    @State private var queue: Queue?
    @State private var error: String?
    @State private var readID: UUID?

    var body: some View {
        let visible = queue?.items.filter { filter.statuses.contains($0.status) } ?? []
        List {
            if let error { Text(error).foregroundStyle(.secondary) }
            if let queue {
                ForEach(queue.errors.indices, id: \.self) { index in
                    Text("\(queue.errors[index].title) · \(queue.errors[index].message)").foregroundStyle(.secondary)
                }
                if visible.isEmpty {
                    ContentUnavailableView("No pull requests here", systemImage: "checkmark.circle")
                }
            }
            ForEach(visible) { item in
                NavigationLink(value: item.ref) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(item.subtitle).font(.subheadline).foregroundStyle(.secondary)
                        Text(item.title).font(.headline)
                        HStack {
                            Text(item.status.replacingOccurrences(of: "-", with: " ").capitalized)
                            if item.checks.total > 0 {
                                Label(item.checks.label, systemImage: item.checks.symbol)
                                    .accessibilityLabel("Checks, \(item.checks.label)")
                            }
                            if let proofs = item.proofCount, proofs > 0 { Label("\(proofs)", systemImage: "paperclip") }
                        }.font(.caption).foregroundStyle(.secondary)
                    }.padding(.vertical, 4)
                }
            }
        }
        .overlay { if queue == nil && error == nil { ProgressView() } }
        .navigationTitle("Review")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu(filter.rawValue, systemImage: "line.3.horizontal.decrease") {
                    Picker("Status", selection: $filter) {
                        ForEach(Filter.allCases, id: \.self) { option in
                            let count = queue?.items.filter { option.statuses.contains($0.status) }.count ?? 0
                            Text("\(option.rawValue) (\(count))").tag(option)
                        }
                    }
                }.labelStyle(.titleAndIcon)
            }
        }
        .navigationDestination(for: PhonePullRequest.Reference.self) { ref in
            ReviewDetail(api: api, ref: ref)
        }
        .refreshable { await refresh(manual: true) }
        .task(id: scene) {
            guard scene == .active else { return }
            while !Task.isCancelled {
                await refresh()
                do { try await Task.sleep(for: .seconds(60)) } catch { return }
            }
        }
    }

    private func refresh(manual: Bool = false) async {
        guard manual || readID == nil else { return }
        let ticket = UUID()
        readID = ticket
        defer { if readID == ticket { readID = nil } }
        do {
            let result: Queue = try await api.postResult("/api/review", ["action":"list", "refresh":manual])
            guard !Task.isCancelled, readID == ticket else { return }
            queue = result
            error = nil
        } catch { if !Task.isCancelled, readID == ticket { self.error = error.localizedDescription } }
    }
}
