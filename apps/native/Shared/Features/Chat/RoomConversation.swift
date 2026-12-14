import SwiftUI

struct RoomConversation: View {
    private struct Post: Decodable, Identifiable, Sendable {
        struct Author: Decodable, Sendable { let kind: String; let name: String? }
        let id, text, createdAt: String
        let author: Author
    }
    private struct Transcript: Decodable, Sendable { let room: PhoneRoom; let messages: [Post] }
    @Environment(\.scenePhase) private var scene
    @Environment(\.dismiss) private var dismiss
    let api: BackendClient
    let id: String
    @State private var transcript: Transcript?
    @State private var draft = ""
    @State private var retry: (text: String, id: String)?
    @State private var sending = false
    @State private var editing = false
    @State private var atBottom = false
    @State private var divider: String?
    @State private var initialTarget: String?
    @State private var loadError: String?
    @State private var sendError: String?
    @State private var revision = 0
    @FocusState private var composing: Bool
    private var writable: Bool { api.record.scopes.contains("chat:write") }
    private var active: Bool { scene == .active && !editing }

    var body: some View {
        Group {
            if let transcript {
                conversation(transcript)
                    .navigationTitle(transcript.room.name)
                    .toolbar {
                        ToolbarItem(placement: .primaryAction) {
                            Button("Chat details", systemImage: "info.circle") { editing = true }
                        }
                    }
                    .sheet(isPresented: $editing) {
                        if writable {
                            RoomEditor(api: api, room: transcript.room) { if $0.isEmpty { dismiss() } }
                        } else {
                            NavigationStack {
                                List {
                                    if let goal = transcript.room.goal, !goal.isEmpty { Section("Goal") { Text(goal) } }
                                    Section("Members") { ForEach(transcript.room.members) { Text($0.name) } }
                                }
                                .navigationTitle("Chat details")
                                .toolbar { Button("Done") { editing = false } }
                            }
                        }
                    }
            } else if let loadError {
                ContentUnavailableView("Chat unavailable", systemImage: "wifi.exclamationmark", description: Text(loadError))
            } else { ProgressView() }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task(id: active ? revision : -1) {
            guard active else { return }
            var first = true
            while !Task.isCancelled {
                do {
                    let refresh = first || loadError != nil ? true : try await needsRefresh()
                    if refresh {
                        let value: Transcript = try await api.postResult("/api/groups", ["action":"read", "id":id, "includeHistory":true])
                        try Task.checkCancellation()
                        if transcript == nil || !atBottom {
                            let receipt = UserDefaults.standard.string(forKey: value.room.receiptKey(api))
                            let after = receipt.flatMap { last in value.messages.firstIndex { $0.id == last } }.map { $0 + 1 } ?? 0
                            if divider == nil && value.room.unread(api) {
                                divider = value.messages.dropFirst(after).first { $0.author.kind == "bot" }?.id
                            }
                        }
                        if transcript == nil { initialTarget = divider == nil ? "bottom" : "unread" }
                        transcript = value
                        loadError = nil
                        first = false
                    }
                } catch { if !Task.isCancelled { loadError = error.localizedDescription } }
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
            }
        }
    }

    private func needsRefresh() async throws -> Bool {
        let rooms = try await PhoneRoom.list(api)
        guard let room = rooms.first(where: { $0.id == id }) else { return true }
        return room.updatedAt != transcript?.room.updatedAt || room.working != transcript?.room.working
    }

    private func conversation(_ value: Transcript) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 16) {
                    if value.messages.isEmpty {
                        ContentUnavailableView("Start the conversation", systemImage: "bubble.left.and.bubble.right",
                                               description: Text(value.room.members.map(\.name).joined(separator: ", ")))
                    }
                    ForEach(value.messages) { post in
                        if post.id == divider {
                            HStack { Divider().frame(height: 1); Text("New messages").font(.caption.bold()); Divider().frame(height: 1) }
                                .foregroundStyle(Color.accentColor).id("unread")
                        }
                        message(post)
                    }
                    if !value.room.working.isEmpty {
                        let names = value.room.members.filter { value.room.working.contains($0.id) }.map(\.name)
                        HStack { ProgressView().controlSize(.small); Text(names.joined(separator: ", ") + " replying…") }
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Color.clear.frame(height: 4).id("bottom")
                        .onScrollVisibilityChange { visible in
                            atBottom = visible
                            if visible && initialTarget == nil { markRead() }
                        }
                }
                .padding()
            }
            .scrollDismissesKeyboard(.interactively)
            .onAppear {
                if let target = initialTarget {
                    proxy.scrollTo(target, anchor: target == "bottom" ? .bottom : .top)
                    initialTarget = nil
                }
            }
            .onChange(of: value.messages.last?.id) {
                if atBottom || value.messages.last?.author.kind == "user" { proxy.scrollTo("bottom", anchor: .bottom) }
                if atBottom { markRead() }
            }
            .onChange(of: active) { if atBottom { markRead() } }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 8) {
                    if let problem = sendError ?? loadError { Text(problem).font(.footnote).foregroundStyle(.red) }
                    if value.room.closed == true { Text("Chat closed").foregroundStyle(.secondary) }
                    else if writable { composer(value.room) }
                }
                .padding(.horizontal).padding(.bottom, 8)
            }
        }
    }

    @ViewBuilder private func message(_ post: Post) -> some View {
        if post.author.kind == "user" {
            Text(post.text).textSelection(.enabled).padding(.horizontal, 14).padding(.vertical, 10)
                .background(Color.accentColor.opacity(0.12), in: .rect(cornerRadius: 19))
                .padding(.leading, 32).frame(maxWidth: .infinity, alignment: .trailing)
        } else if post.author.kind == "bot" {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(post.author.name ?? "Tot").font(.subheadline.weight(.semibold))
                    if let date = NativeTimestampParser.parse(post.createdAt) {
                        Text(date, style: .time).font(.caption).foregroundStyle(.secondary)
                    }
                }
                MarkdownView(text: post.text)
            }.frame(maxWidth: .infinity, alignment: .leading)
        } else { Text(post.text).font(.footnote).foregroundStyle(.secondary) }
    }

    private func markRead() {
        guard active, let room = transcript?.room, let reply = room.latestReplyId else { return }
        UserDefaults.standard.set(reply, forKey: room.receiptKey(api))
    }

    private func composer(_ room: PhoneRoom) -> some View {
        HStack(alignment: .bottom, spacing: 8) {
            Menu("Mention", systemImage: "at") {
                Button("Everyone") { draft += "@everyone "; composing = true }
                ForEach(room.members) { member in
                    Button(member.name) { draft += "@\(member.name) "; composing = true }
                }
            }.labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
            TextField("Message", text: $draft, axis: .vertical)
                .lineLimit(1...6).focused($composing).padding(.vertical, 11)
            if draft.isEmpty && !room.working.isEmpty {
                Button("Stop replies", systemImage: "stop.circle.fill") { submit(stop: true) }
                    .labelStyle(.iconOnly).font(.title).frame(width: 44, height: 44)
            } else {
                Button("Send", systemImage: "arrow.up.circle.fill") { submit(stop: false) }
                    .labelStyle(.iconOnly).font(.title).frame(width: 44, height: 44)
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .disabled(sending)
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
    }

    private func submit(stop: Bool) {
        guard !sending else { return }
        let text = draft
        let messageID = retry.flatMap { $0.text == text ? $0.id : nil } ?? UUID().uuidString
        sending = true
        Task {
            defer { sending = false }
            do {
                if stop { try await api.post("/api/groups", ["action":"stop", "id":id]) }
                else {
                    retry = (text, messageID)
                    try await api.post("/api/groups", ["action":"post", "id":id, "text":text, "messageId":messageID])
                    retry = nil
                    draft = ""
                }
                revision += 1
                sendError = nil
            } catch { sendError = error.localizedDescription }
        }
    }
}
