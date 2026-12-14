import SwiftUI

struct RoomEditor: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let api: BackendClient
    let room: PhoneRoom?
    let completed: (String) -> Void
    @State private var name = ""
    @State private var goal = ""
    @State private var project = ""
    @State private var members = Set<String>()
    @State private var saving = false
    @State private var error: String?
    @State private var confirming = false
    @State private var initialized = false

    private var projects: [TotStore.PhoneChannel] {
        store.drawerProjectChannels(folders: []).compactMap(\.channel)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Chat name", text: $name)
                    TextField("Goal (optional)", text: $goal, axis: .vertical).lineLimit(2...5)
                    Picker("Project", selection: $project) {
                        Text("None").tag("")
                        ForEach(projects) { Text($0.title).tag($0.id) }
                    }
                    .onChange(of: project) { _, id in if !id.isEmpty { members.insert(id) } }
                }
                Section("Members · \(members.count) of 12") {
                    member("tot", store.nickname, "sparkles")
                    ForEach(store.phonePersonas) { member($0.id, $0.title, "person") }
                    ForEach(projects) { member($0.id, $0.title, "folder") }
                    ForEach(room?.members ?? []) { row in
                        if row.id != "tot" && !(projects + store.phonePersonas).contains(where: { $0.id == row.id }) {
                            member(row.id, row.name, "person.crop.circle.badge.questionmark")
                        }
                    }
                }
                if let error { Text(error).foregroundStyle(.red) }
                if let room {
                    Section {
                        Button(room.closed == true ? "Reopen chat" : "Close chat") {
                            save(["action":"update", "id":room.id, "closed":room.closed != true])
                        }
                        Button("Delete chat", role: .destructive) { confirming = true }
                            .confirmationDialog("Delete this chat and its history?", isPresented: $confirming, titleVisibility: .visible) {
                                Button("Delete chat", role: .destructive) { save(["action":"delete", "id":room.id]) }
                            }
                    }
                }
            }
            .disabled(saving)
            .navigationTitle(room == nil ? "New chat" : "Chat details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(room == nil ? "Create" : "Save") {
                        var body: [String: Any] = ["action": room == nil ? "create" : "update", "name": name,
                                                   "goal": goal, "projectBotId": project]
                        if let room { body["id"] = room.id }
                        if Set(room?.members.map(\.id) ?? []) != members { body["memberIds"] = members.sorted() }
                        save(body)
                    }
                    .disabled(saving || members.subtracting(["tot"]).isEmpty || members.count > 12 || goal.count > 500)
                }
            }
            .interactiveDismissDisabled(saving)
            .onAppear {
                guard !initialized else { return }
                initialized = true
                name = room?.name ?? ""
                goal = room?.goal ?? ""
                project = room?.projectBotId ?? ""
                members = Set(room?.members.map(\.id) ?? [])
            }
        }
    }

    private func member(_ id: String, _ title: String, _ symbol: String) -> some View {
        Button {
            if !members.insert(id).inserted { members.remove(id) }
        } label: {
            HStack {
                Label(title, systemImage: symbol)
                Spacer()
                if members.contains(id) { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(id == project)
        .accessibilityAddTraits(members.contains(id) ? .isSelected : [])
    }

    private func save(_ body: [String: Any]) {
        guard !saving else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                struct Created: Decodable, Sendable { let id: String }
                let id: String
                if let room {
                    try await api.post("/api/groups", body)
                    id = body["action"] as? String == "delete" ? "" : room.id
                } else {
                    let created: Created = try await api.postResult("/api/groups", body)
                    id = created.id
                }
                dismiss()
                completed(id)
            } catch { self.error = error.localizedDescription }
        }
    }
}
