import SwiftUI

struct PhoneRoom: Decodable, Identifiable, Sendable {
    struct Member: Decodable, Identifiable, Sendable {
        let id, name: String
    }
    struct Preview: Decodable, Sendable {
        let text, at, author: String
    }
    struct Catalog: Decodable, Sendable { let groups: [PhoneRoom] }
    let id, name, updatedAt: String
    let members: [Member]
    let working: [String]
    let projectBotId, goal, latestReplyId: String?
    let closed: Bool?
    let latest: Preview?

    @MainActor func receiptKey(_ api: BackendClient) -> String {
        "tot.group.\(api.record.instanceId).\(api.record.deviceId).\(id)"
    }

    @MainActor func unread(_ api: BackendClient) -> Bool {
        guard closed != true, let latestReplyId else { return false }
        return UserDefaults.standard.string(forKey: receiptKey(api)) != latestReplyId
    }

    @MainActor static func list(_ api: BackendClient) async throws -> [PhoneRoom] {
        let catalog: Catalog = try await api.postResult("/api/groups", ["action": "list"])
        return catalog.groups.sorted { $0.updatedAt > $1.updatedAt }
    }
}

struct NativeChats: View {
    let api: BackendClient
    @Environment(TotStore.self) private var store
    @Environment(\.scenePhase) private var scene
    @State private var rooms: [PhoneRoom]?
    @State private var creating = false
    @State private var showClosed = false
    @State private var selected: String?
    @State private var error: String?
    @State private var search = ""

    var body: some View {
        let visible = (rooms ?? []).filter {
            ($0.closed == true) == showClosed && (search.isEmpty || $0.name.localizedStandardContains(search))
        }
        List {
            if let error { Text(error).foregroundStyle(.secondary) }
            ForEach(visible) { room in
                Button { selected = room.id } label: {
                    HStack(spacing: 12) {
                        Image(systemName: room.members.count > 1 ? "person.2.fill" : "person.fill")
                            .font(.title3).foregroundStyle(Color.accentColor)
                            .frame(width: 44, height: 44)
                            .background(Color.accentColor.opacity(0.12), in: .circle)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(room.name).font(.headline).lineLimit(2)
                                Spacer()
                                if room.unread(api) { UnreadIndicator() }
                                if let at = room.latest?.at, let date = NativeTimestampParser.parse(at) {
                                    Text(date, format: .relative(presentation: .named)).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            Text(preview(room)).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                        }
                    }
                    .padding(.vertical, 5)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
        .listStyle(.plain)
        .navigationTitle(showClosed ? "Closed chats" : "Chats")
        .searchable(text: $search, prompt: "Search chats")
        .overlay {
            if rooms == nil && error == nil { ProgressView() }
            else if visible.isEmpty && error == nil {
                if search.isEmpty { ContentUnavailableView(showClosed ? "No closed chats" : "No chats yet", systemImage: "bubble.left.and.bubble.right") }
                else { ContentUnavailableView.search(text: search) }
            }
        }
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button(showClosed ? "Show open chats" : "Show closed chats", systemImage: showClosed ? "bubble.left.and.bubble.right" : "archivebox") { showClosed.toggle() }
                if api.record.scopes.contains("chat:write") {
                    Button("New chat", systemImage: "square.and.pencil") { creating = true }
                }
            }
        }
        .sheet(isPresented: $creating) {
            RoomEditor(api: api, room: nil) { id in
                showClosed = false
                selected = id
            }
        }
        .navigationDestination(item: $selected) { id in
            RoomConversation(api: api, id: id)
        }
        .refreshable { await refresh() }
        .task(id: scene == .active && selected == nil) {
            guard scene == .active, selected == nil else { return }
            await store.refreshPhoneActivity()
            while !Task.isCancelled {
                await refresh()
                do { try await Task.sleep(for: .seconds(4)) } catch { return }
            }
        }
    }

    private func preview(_ room: PhoneRoom) -> String {
        let working = room.members.filter { room.working.contains($0.id) }.map(\.name)
        if !working.isEmpty { return working.joined(separator: ", ") + " replying…" }
        if let latest = room.latest { return "\(latest.author): \(latest.text)" }
        return room.members.map(\.name).joined(separator: ", ")
    }

    private func refresh() async {
        do {
            let result = try await PhoneRoom.list(api)
            guard !Task.isCancelled else { return }
            rooms = result
            error = nil
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}
