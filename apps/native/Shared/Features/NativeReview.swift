import SwiftUI

struct PhonePullRequest: Decodable, Sendable, Identifiable {
    struct Reference: Decodable, Hashable, Sendable {
        let projectId, host, repository: String
        let number: Int
        var payload: [String: Any] {
            ["projectId": projectId, "host": host, "repository": repository, "number": number]
        }
    }
    struct Counts: Decodable, Sendable { let passed, failed, pending, total: Int }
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
    let body, headSha, headBranch, baseBranch, author, mergeability: String?
    let canMerge, isDraft: Bool?
    let additions, deletions, changedFiles, proofCount: Int?
    let checks: Counts
    let decision: Decision?
    let allChecks: [Check]?
    let blockers: [Blocker]
    let proof: [Proof]?
    var subtitle: String { "\(project.title ?? ref.repository) #\(ref.number)" }
}

struct ChatPullEvent: Decodable, Identifiable, Equatable, Sendable {
    let key, projectTitle, title, state, createdAt: String
    let ref: PhonePullRequest.Reference
    var id: String { key }
    var label: String {
        switch state {
        case "merged": "Merged"
        case "closed": "Closed"
        case "draft": "Draft"
        default: "Opened"
        }
    }
    var color: Color {
        switch state {
        case "merged": .purple
        case "closed": .red
        case "draft": .secondary
        default: .green
        }
    }
}

extension EnvironmentValues {
    @Entry var chatPullEvents: [ChatPullEvent] = []
}

struct ChatPullFeed: ViewModifier {
    private struct Queue: Decodable, Sendable { let pullEvents: [ChatPullEvent]? }
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scene
    @State private var events: [ChatPullEvent] = []
    @State private var owner: String?

    func body(content: Content) -> some View {
        let api = store.phase == "Connected" && !store.restoredSnapshot ? store.api : nil
        let id = api.map(ObjectIdentifier.init)
        content.environment(\.chatPullEvents, owner == api?.record.deviceId ? events : [])
            .task(id: scene == .active ? id : nil) {
                guard scene == .active, let api, api.record.scopes.contains("read") else { return }
                while !Task.isCancelled {
                    if let queue: Queue = try? await api.postResult("/api/review", ["action": "list"]),
                       !Task.isCancelled, store.api === api {
                        let next = (queue.pullEvents ?? []).sorted { ($0.createdAt, $0.key) < ($1.createdAt, $1.key) }
                        if events != next { events = next }
                        owner = api.record.deviceId
                    }
                    do { try await Task.sleep(for: .seconds(60)) } catch { return }
                }
            }
    }
}

struct ChatPullPlacement {
    private(set) var before: [String: [ChatPullEvent]] = [:]
    private(set) var trailing: [ChatPullEvent] = []

    init<Rows: Collection>(_ events: [ChatPullEvent], rows: Rows, hasEarlier: Bool,
                           timestamp: (Rows.Element) -> String?) where Rows.Element: Identifiable, Rows.Element.ID == String {
        guard !events.isEmpty else { return }
        var index = events.startIndex
        var first = true
        for row in rows {
            guard let time = timestamp(row), let date = NativeTimestampParser.parse(time) else { continue }
            while index < events.endIndex {
                let event = events[index]
                guard let opened = NativeTimestampParser.parse(event.createdAt) else { index += 1; continue }
                if opened >= date { break }
                if !first || !hasEarlier { before[row.id, default: []].append(event) }
                index += 1
            }
            first = false
            if index == events.endIndex { return }
        }
        if !first || !hasEarlier { trailing = Array(events[index...]) }
    }
}

struct ChatPullRows: View {
    let events: [ChatPullEvent]
    @Environment(TotStore.self) private var store
    @State private var selected: ChatPullEvent?

    var body: some View {
        if !events.isEmpty {
            VStack(spacing: 4) {
                ForEach(events) { event in
                    Button { selected = event } label: {
                        HStack(spacing: 6) {
                            Image(systemName: event.state == "merged" ? "arrow.triangle.merge" : "arrow.triangle.branch")
                                .foregroundStyle(event.color)
                            Text(event.label).foregroundStyle(event.color)
                            Text(verbatim: "\(event.projectTitle) #\(event.ref.number)").fontWeight(.medium)
                            Text(event.title).foregroundStyle(.secondary).layoutPriority(-1)
                            Image(systemName: "chevron.forward").font(.caption2).foregroundStyle(.secondary)
                        }
                        .font(.caption).lineLimit(1)
                        .padding(8).background(event.color.opacity(0.09), in: .rect(cornerRadius: 7))
                        .frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(event.label) pull request \(event.projectTitle) #\(String(event.ref.number)), \(event.title)")
                }
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity)
            .sheet(item: $selected) { event in
                if let api = store.api {
                    NavigationStack {
                        ReviewDetail(api: api, ref: event.ref)
                            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { selected = nil } } }
                    }
                }
            }
        }
    }
}
