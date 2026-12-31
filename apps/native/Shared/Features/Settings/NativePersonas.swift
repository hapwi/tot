import SwiftUI
import PhotosUI
import ImageIO
import UniformTypeIdentifiers

/// Native Act As personas: the same `/api/act-as` contracts as desktop Settings → Personas.
struct NativePersonas: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @State private var personas: [PersonaRecord]?
    @State private var loadError: String?
    @State private var failure: String?
    @State private var notice: String?
    @State private var editing: PersonaDraft?
    @State private var deleting: PersonaRecord?
    @State private var removing: String?

    private var canWrite: Bool { store.connection?.scopes.contains("settings:write") == true }
    private var canChat: Bool { store.connection?.canChat == true }

    var body: some View {
        ZStack {
            if store.api == nil {
                ContentUnavailableView("Host unavailable", systemImage: "network.slash",
                                       description: Text("Reconnect to manage personas."))
            } else if let personas {
                if personas.isEmpty { empty } else { list(personas) }
            } else if let loadError {
                ContentUnavailableView {
                    Label("Personas unavailable", systemImage: "exclamationmark.circle")
                } description: { Text(loadError) } actions: {
                    Button("Try again") { Task { await load() } }
                }
            } else {
                SettingsLoading(label: "Loading personas")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { theme.background.ignoresSafeArea() }
        .navigationTitle("Personas").inlineNavigationTitle()
        .toolbar {
            if canWrite || canChat {
                PhoneToolbarActions {
                    Menu {
                        if canWrite { Button("New persona", systemImage: "plus") { editing = PersonaDraft() } }
                        if canChat { Button("Create with Tot", systemImage: "bubble.left") { compose("/actas ") } }
                    } label: { PhoneToolbarSymbol(title: "Add persona", name: "plus") }
                }
            }
        }
        .task(id: store.connection?.deviceId) {
            // While a persona works, keep its card current, as desktop does.
            while !Task.isCancelled {
                await load()
                let active = personas?.contains { $0.status.state != .ready } == true
                do { try await Task.sleep(for: .seconds(active ? 3 : 20)) } catch { return }
            }
        }
        .refreshable { await load() }
        .sheet(item: $editing) { draft in
            PersonaEditor(initial: draft) { await load() }.phoneDrawerSurface()
        }
        .confirmationDialog("Delete \(deleting?.name ?? "persona")?", isPresented: Binding(
            get: { deleting != nil }, set: { if !$0 { deleting = nil } }
        ), titleVisibility: .visible, presenting: deleting) { persona in
            Button("Delete", role: .destructive) { Task { await remove(persona) } }
        } message: { _ in Text("Its routines and past work stay.") }
        .alert("Personas", isPresented: Binding(get: { failure != nil || notice != nil }, set: { if !$0 { failure = nil; notice = nil } })) {
            Button("OK", role: .cancel) { }
        } message: { Text(failure ?? notice ?? "") }
    }

    private var empty: some View {
        List {
            Section {
                VStack(spacing: 8) {
                    Image(systemName: "person.2").font(.largeTitle).foregroundStyle(.secondary)
                    Text("No personas yet").font(.headline)
                    if canWrite {
                        Button("New persona", systemImage: "plus") { editing = PersonaDraft() }
                            .buttonStyle(.borderedProminent)
                    }
                    if canChat {
                        Text("Give Tot a role to create, or choose an idea below.").font(.callout).foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                }
                .frame(maxWidth: .infinity).padding(.vertical, 12)
            }
            .listRowBackground(Color.clear)
            if canChat {
                Section("Ideas") {
                    ForEach(PersonaIdea.all, id: \.title) { idea in
                        Button { compose(idea.prompt) } label: {
                            HStack(spacing: 12) {
                                PersonaTile(id: idea.title, icon: idea.icon, color: idea.color, updatedAt: "", size: 32)
                                Text(idea.title).foregroundStyle(theme.foreground)
                            }
                        }
                    }
                }
                .listRowBackground(theme.card)
            }
        }
        .phoneListSurface()
    }

    private func list(_ personas: [PersonaRecord]) -> some View {
        List {
            Section {
                ForEach(personas) { persona in
                    row(persona)
                        .swipeActions(edge: .trailing) {
                            if canWrite {
                                Button("Delete", systemImage: "trash", role: .destructive) { deleting = persona }
                                Button("Edit", systemImage: "pencil") { editing = PersonaDraft(persona) }
                            }
                        }
                        .contextMenu { actions(persona) }
                }
            } header: { Text("Your personas") } footer: {
                Text(canWrite ? "Type a persona’s command in chat to call it. Changes apply to its next request."
                     : "This device can view personas. Pair with settings access to change them.")
            }
            .listRowBackground(theme.card)
        }
        .phoneListSurface()
    }

    private func row(_ persona: PersonaRecord) -> some View {
        let status = persona.status
        return HStack(alignment: .top, spacing: 12) {
            PersonaTile(id: persona.id, icon: persona.icon, color: persona.color, updatedAt: persona.updatedAt, size: 40)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(persona.name).font(.body.weight(.medium))
                    Text("/\(persona.id)").font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                Text(persona.description.isEmpty ? "No description yet." : persona.description)
                    .font(.callout).foregroundStyle(.secondary).lineLimit(3)
                let details = [status.detail, persona.routineIds.isEmpty ? nil : plural(persona.routineIds.count, "routine")].compactMap { $0 }
                if status.state != .ready || !details.isEmpty {
                    HStack(spacing: 8) {
                        if status.state != .ready {
                            HStack(spacing: 5) {
                                Circle().fill(status.state == .attention ? theme.waiting : theme.foreground.opacity(0.6)).frame(width: 6, height: 6)
                                Text(status.label)
                            }
                            .foregroundStyle(status.state == .attention ? theme.waiting : .secondary)
                        }
                        ForEach(details, id: \.self) { Text($0).foregroundStyle(.secondary) }
                    }
                    .font(.caption)
                }
            }
            Spacer(minLength: 0)
            if removing == persona.id {
                ProgressView()
            } else if canWrite || canChat {
                Menu { actions(persona) } label: {
                    Image(systemName: "ellipsis.circle").font(.title3).foregroundStyle(.secondary).frame(minWidth: 44, minHeight: 44)
                }
                .accessibilityLabel("Manage \(persona.name)")
            }
        }
        .padding(.vertical, 4)
        .contentShape(.rect)
        .onTapGesture { if canWrite { editing = PersonaDraft(persona) } }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private func actions(_ persona: PersonaRecord) -> some View {
        if canChat {
            Button("Chat with persona", systemImage: "bubble.left") { compose("/\(persona.id) ") }
            Button("Edit with Tot", systemImage: "wand.and.stars") { compose("Change my /\(persona.id) persona so it ") }
        }
        if canWrite {
            Button("Edit", systemImage: "pencil") { editing = PersonaDraft(persona) }
            Divider()
            Button("Delete…", systemImage: "trash", role: .destructive) { deleting = persona }
        }
    }

    private func compose(_ text: String) {
        do { try store.insertPanelDraft(text); notice = "Added to your chat draft. Return to the conversation to finish it." }
        catch { failure = error.localizedDescription }
    }

    private func load() async {
        guard let api = store.api else { return }
        do {
            if personas == nil, let cached: PersonasPayload = await api.cachedSetting(BackendClient.personasPath) { personas = cached.personas }
            let result: PersonasPayload = try await api.setting(BackendClient.personasPath)
            personas = result.personas; loadError = nil
        } catch is CancellationError {
        } catch {
            if personas == nil { loadError = error.localizedDescription }
        }
    }

    private func remove(_ persona: PersonaRecord) async {
        guard let api = store.api else { return }
        removing = persona.id
        defer { removing = nil }
        do { try await api.post("/api/act-as", ["action": "delete", "id": persona.id]); await load() }
        catch { failure = error.localizedDescription }
    }
}

// MARK: - Editor

struct NewPersonaSheet: View {
    @Environment(TotStore.self) private var store

    var body: some View {
        PersonaEditor(initial: PersonaDraft()) { await store.refreshPhoneActivity() }
            .phoneDrawerSurface()
    }
}

private struct PersonaEditor: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @Environment(\.dismiss) private var dismiss
    let initial: PersonaDraft
    let saved: () async -> Void
    @State private var draft: PersonaDraft
    @State private var commandEdited: Bool
    @State private var busy = false
    @State private var error: String?
    @State private var confirmDiscard = false
    @State private var pickingIcon = false

    private var ready: Bool {
        !draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !draft.id.isEmpty
            && !draft.instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    private var changed: Bool { draft != initial }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 14) {
                        Button { pickingIcon = true } label: {
                            Group {
                                if let picture = draft.picture { picture.image.resizable().scaledToFill() }
                                else { PersonaTile(id: draft.previousId ?? "new", icon: draft.icon, color: draft.color, updatedAt: draft.updatedAt, size: 56) }
                            }
                            .frame(width: 56, height: 56).clipShape(.rect(cornerRadius: 14))
                            .overlay(alignment: .bottomTrailing) {
                                Image(systemName: "pencil.circle.fill").font(.title3).symbolRenderingMode(.palette)
                                    .foregroundStyle(Color(uiColor: .systemBackground), Color.primary).offset(x: 6, y: 6)
                            }
                        }
                        .buttonStyle(.plain).accessibilityLabel("Choose icon")
                        VStack(alignment: .leading, spacing: 8) {
                            TextField("Fantasy Manager", text: $draft.name)
                                .font(.headline).accessibilityLabel("Persona name")
                                .onChange(of: draft.name) { _, name in if !commandEdited { draft.id = commandFor(name) } }
                            HStack(spacing: 2) {
                                Text("/").foregroundStyle(.secondary)
                                TextField("fantasy-manager", text: Binding(get: { draft.id }, set: { value in
                                    commandEdited = true
                                    draft.id = String(value.lowercased().map { $0.isLetter && $0.isASCII || $0.isNumber && $0.isASCII || $0 == "-" ? $0 : "-" }.prefix(40))
                                }))
                                .font(.callout.monospaced()).secretEntry().accessibilityLabel("Command")
                            }
                        }
                    }
                } footer: { Text("Type the command in chat to call it.") }
                .listRowBackground(theme.card)

                Section {
                    TextField("Checks my lineup, watches the waiver wire and suggests trades", text: Binding(
                        get: { draft.description },
                        set: { draft.description = String($0.replacingOccurrences(of: "\n", with: " ").prefix(300)) }
                    ), axis: .vertical)
                    .lineLimit(2...5)
                } header: { Text("Description") } footer: { Text("What it does and when to call it. Shown in suggestions.") }
                .listRowBackground(theme.card)

                Section {
                    TextEditor(text: $draft.instructions)
                        .frame(minHeight: 220).font(.callout)
                        .scrollContentBackground(.hidden)
                        .overlay(alignment: .topLeading) {
                            if draft.instructions.isEmpty {
                                Text("How this persona works…").font(.callout).foregroundStyle(.tertiary)
                                    .padding(.top, 8).padding(.leading, 5).allowsHitTesting(false)
                            }
                        }
                        .accessibilityLabel("Persona instructions")
                    if draft.instructions.isEmpty {
                        Button("Start from an outline", systemImage: "list.bullet.rectangle") { draft.instructions = personaStarter }
                    }
                } header: { Text("Instructions") } footer: {
                    if let error { Text(error).foregroundStyle(theme.destructive) }
                    else { Text("Changes apply to the persona’s next request.") }
                }
                .listRowBackground(theme.card)
            }
            .phoneListSurface()
            .dismissKeyboardOnScroll()
            .navigationTitle(initial.previousId == nil ? "New persona" : "Edit \(initial.name)").inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { if changed { confirmDiscard = true } else { dismiss() } }.disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button(initial.previousId == nil ? "Create" : "Save") { Task { await save() } }
                            .disabled(!ready || (initial.previousId != nil && !changed))
                    }
                }
            }
            .navigationDestination(isPresented: $pickingIcon) { PersonaIconPicker(draft: $draft) }
            .confirmationDialog("Discard changes?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Discard changes", role: .destructive) { dismiss() }
            }
        }
        .interactiveDismissDisabled(busy || changed)
    }

    init(initial: PersonaDraft, saved: @escaping () async -> Void) {
        self.initial = initial
        self.saved = saved
        _draft = State(initialValue: initial)
        _commandEdited = State(initialValue: initial.previousId != nil)
    }

    private func save() async {
        guard let api = store.api else { error = "Reconnect to the host first."; return }
        busy = true; error = nil
        defer { busy = false }
        do {
            var body: [String: Any] = [
                "action": "save", "id": draft.id, "name": draft.name, "description": draft.description,
                "instructions": draft.instructions, "icon": draft.icon ?? "", "color": draft.color.rawValue,
            ]
            if let previousId = draft.previousId { body["previousId"] = previousId }
            let saved: PersonaRecord = try await api.postResult("/api/act-as", body)
            if let picture = draft.picture {
                try await api.post("/api/act-as/picture", ["id": saved.id, "dataUrl": "data:image/jpeg;base64," + picture.jpeg.base64EncodedString()])
            }
            await self.saved()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

private struct PersonaIconPicker: View {
    @Environment(\.conversationTheme) private var theme
    @Binding var draft: PersonaDraft
    @State private var query = ""
    @State private var photo: PhotosPickerItem?
    @State private var photoError: String?

    private var keys: [String] {
        let term = query.trimmingCharacters(in: .whitespaces).lowercased()
        return personaIconKeys.filter { term.isEmpty || $0.contains(term) }
    }
    private var hasPhoto: Bool { draft.picture != nil || draft.icon?.hasPrefix("file:") == true }

    var body: some View {
        List {
            Section("Color") {
                HStack {
                    ForEach(PersonaColor.allCases, id: \.self) { color in
                        Button { draft.color = color } label: {
                            Circle().fill(color.tint).frame(width: 26, height: 26)
                                .overlay { if draft.color == color { Circle().stroke(theme.foreground.opacity(0.7), lineWidth: 2).padding(-4) } }
                                .frame(maxWidth: .infinity, minHeight: 36)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(color.rawValue) tile")
                        .accessibilityAddTraits(draft.color == color ? .isSelected : [])
                    }
                }
            }
            .listRowBackground(theme.card)

            Section("Icon") {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 6), spacing: 6) {
                    ForEach(keys, id: \.self) { key in
                        let chosen = !hasPhoto && draft.icon == "hi:\(key)"
                        Button {
                            draft.icon = "hi:\(key)"; draft.picture = nil
                        } label: {
                            Image(systemName: personaSymbol("hi:\(key)"))
                                .font(.system(size: 18))
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .foregroundStyle(chosen ? draft.color.tint : theme.foreground.opacity(0.75))
                                .background(chosen ? draft.color.tint.opacity(0.15) : .clear, in: .rect(cornerRadius: 10))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(key)
                        .accessibilityAddTraits(chosen ? .isSelected : [])
                    }
                }
                .padding(.vertical, 4)
                if keys.isEmpty { Text("No icons match.").foregroundStyle(.secondary) }
            }
            .listRowBackground(theme.card)

            Section {
                PhotosPicker(selection: $photo, matching: .images) {
                    Label(hasPhoto ? "Change photo" : "Use a photo", systemImage: "photo")
                }
                if hasPhoto {
                    Button("Remove photo", systemImage: "xmark.circle", role: .destructive) {
                        draft.picture = nil
                        if draft.icon?.hasPrefix("file:") != false { draft.icon = "hi:acting" }
                    }
                }
            } footer: { if let photoError { Text(photoError).foregroundStyle(theme.destructive) } }
            .listRowBackground(theme.card)
        }
        .phoneListSurface()
        .searchable(text: $query, prompt: "Search icons")
        .navigationTitle("Icon").inlineNavigationTitle()
        .onChange(of: photo) { _, item in
            guard let item else { return }
            Task {
                photoError = nil
                do {
                    guard let data = try await item.loadTransferable(type: Data.self) else { throw TotError.message("The photo could not be read.") }
                    draft.picture = try await PersonaPicture.prepare(data)
                } catch { photoError = error.localizedDescription }
                photo = nil
            }
        }
    }
}

// MARK: - Tile

/// An uploaded picture, or the persona's icon on its colored tile.
struct PersonaTile: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    let id: String
    let icon: String?
    let color: PersonaColor
    let updatedAt: String
    let size: CGFloat
    @State private var image: CGImage?

    private var projectId: String? {
        if id.hasPrefix("project:") { return String(id.dropFirst("project:".count)) }
        return store.personaProfiles[id]?.projectId
    }

    var body: some View {
        Group {
            if let projectId {
                ProjectIconView(projectId: projectId, size: size, name: store.personaName(id))
            } else {
                ZStack {
                    theme.card
                    color.tint.opacity(0.18)
                    if icon?.hasPrefix("file:") == true, let image {
                        Image(decorative: image, scale: 1).resizable().scaledToFill()
                    } else {
                        Image(systemName: personaSymbol(icon))
                            .font(.system(size: size * 0.45, weight: .medium))
                            .foregroundStyle(theme.foreground)
                    }
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(.rect(cornerRadius: size * 0.28))
        .accessibilityHidden(true)
        .task(id: [store.connection?.deviceId ?? "", store.connection?.origin ?? "", id, icon ?? "", updatedAt]) {
            guard projectId == nil, icon?.hasPrefix("file:") == true, let api = store.api else { image = nil; return }
            let key = "persona:" + id
            let cache = AvatarImageCache.shared
            let cached = await cache.read(key, for: api.record)
            guard !Task.isCancelled, store.api === api else { return }
            image = cached?.image
            guard cached?.version != updatedAt else { return }
            var components = URLComponents()
            components.path = "/api/act-as/picture"
            components.queryItems = [URLQueryItem(name: "id", value: id), URLQueryItem(name: "v", value: updatedAt)]
            guard let path = components.string, let data = try? await api.getData(path),
                  !Task.isCancelled, store.api === api,
                  let thumbnail = await cache.accept(data, key: key, version: updatedAt, record: api.record, size: 160),
                  !Task.isCancelled, store.api === api else { return }
            image = thumbnail
        }
    }
}

// MARK: - Model

enum PersonaColor: String, CaseIterable, Sendable {
    case slate, red, orange, amber, green, teal, blue, indigo, violet, pink
    var tint: Color {
        switch self {
        case .slate: Color(red: 0.39, green: 0.45, blue: 0.55)
        case .red: .red
        case .orange: .orange
        case .amber: Color(red: 0.96, green: 0.62, blue: 0.04)
        case .green: .green
        case .teal: .teal
        case .blue: .blue
        case .indigo: .indigo
        case .violet: .purple
        case .pink: .pink
        }
    }
}

private struct PersonaRecord: Decodable, Identifiable, Sendable {
    struct Thread: Decodable, Sendable { let working: Bool?; let attention: String? }
    let id: String
    let name: String
    let description: String
    let instructions: String
    let icon: String?
    let color: PersonaColor
    let routineIds: [String]
    let updatedAt: String
    let threads: [Thread]?
    let working: Bool?
    let attention: String?

    enum CodingKeys: String, CodingKey { case id, name, description, instructions, icon, color, routineIds, updatedAt, threads, working, attention }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        description = (try? c.decode(String.self, forKey: .description)) ?? ""
        instructions = (try? c.decode(String.self, forKey: .instructions)) ?? ""
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        color = (try? c.decode(String.self, forKey: .color)).flatMap(PersonaColor.init(rawValue:)) ?? .slate
        routineIds = (try? c.decode([String].self, forKey: .routineIds)) ?? []
        updatedAt = (try? c.decode(String.self, forKey: .updatedAt)) ?? ""
        threads = (try? c.decodeIfPresent([Lossy<Thread>].self, forKey: .threads))?.compactMap(\.value)
        working = try? c.decodeIfPresent(Bool.self, forKey: .working)
        attention = try? c.decodeIfPresent(String.self, forKey: .attention)
    }

    enum Activity { case ready, working, attention }
    /// Mirrors desktop `personaStatus`.
    var status: (state: Activity, label: String, detail: String?) {
        let busy = threads?.filter { $0.working == true && $0.attention == nil }.count ?? 0
        let needs = threads.map { $0.isEmpty ? attention : $0.first { $0.attention != nil }?.attention } ?? attention
        if let needs {
            return (.attention, needs == "approval" ? "Approval needed" : "Needs your response",
                    busy > 0 ? "\(busy) other \(busy == 1 ? "thread is" : "threads are") working" : nil)
        }
        if busy > 0 || (threads?.isEmpty ?? true) && working == true {
            return (.working, busy > 1 ? "Working in \(busy) threads" : "Working", nil)
        }
        return (.ready, "Ready", nil)
    }
}

private struct PersonasPayload: Decodable, Sendable {
    let personas: [PersonaRecord]
    enum CodingKeys: String, CodingKey { case personas }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let rows = try? c.decode([Lossy<PersonaRecord>].self, forKey: .personas) else {
            throw TotError.message("The host returned an unreadable persona list. Pull to retry.")
        }
        personas = rows.compactMap(\.value)
    }
}

private struct PersonaPicture: Equatable {
    let jpeg: Data
    let image: Image
    static func == (a: Self, b: Self) -> Bool { a.jpeg == b.jpeg }

    /// The host accepts at most ~3 MB of JSON, so send a 768-pixel JPEG.
    @concurrent static func encode(_ data: Data) async throws -> Data {
        guard data.count <= 50 * 1024 * 1024,
              let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 768,
              ] as CFDictionary) else { throw TotError.message("Choose a PNG, JPEG, WebP or GIF picture.") }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw TotError.message("The picture could not be prepared.")
        }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        guard CGImageDestinationFinalize(destination), output.length <= 2 * 1024 * 1024 else {
            throw TotError.message("The picture is too large. Choose a smaller one.")
        }
        return output as Data
    }

    @MainActor static func prepare(_ data: Data) async throws -> PersonaPicture {
        let jpeg = try await encode(data)
        guard let source = CGImageSourceCreateWithData(jpeg as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
            throw TotError.message("The picture could not be prepared.")
        }
        return PersonaPicture(jpeg: jpeg, image: Image(decorative: image, scale: 1))
    }
}

private struct PersonaDraft: Identifiable, Equatable {
    var previousId: String?
    var id = ""
    var name = ""
    var description = ""
    var icon: String? = "hi:acting"
    var color: PersonaColor = .violet
    var instructions = ""
    var picture: PersonaPicture?
    var updatedAt = ""

    init() {}
    init(_ persona: PersonaRecord) {
        previousId = persona.id; id = persona.id; name = persona.name; description = persona.description
        icon = persona.icon ?? "hi:acting"; color = persona.color; instructions = persona.instructions
        updatedAt = persona.updatedAt
    }
}

private struct PersonaIdea {
    let title: String, prompt: String, icon: String, color: PersonaColor
    static let all = [
        PersonaIdea(title: "Fantasy manager", prompt: "/actas my fantasy football manager", icon: "hi:football", color: .green),
        PersonaIdea(title: "Inbox triage", prompt: "/actas an inbox triager that sorts my email each morning", icon: "hi:mail", color: .blue),
        PersonaIdea(title: "Trip planner", prompt: "/actas a trip planner for weekend getaways", icon: "hi:travel", color: .violet),
    ]
}

/// Desktop's curated Hugeicons keys, drawn with their closest SF Symbols.
private let personaSymbols: KeyValuePairs<String, String> = [
    "acting": "theatermasks", "bot": "cpu", "football": "football", "soccer": "soccerball",
    "basketball": "basketball", "fitness": "dumbbell", "health": "stethoscope", "heart": "heart",
    "mail": "envelope", "chat": "bubble.left", "calendar": "calendar", "time": "clock",
    "daily": "sun.max", "tasks": "checklist", "notes": "book.closed", "ideas": "lightbulb",
    "goals": "target", "research": "magnifyingglass", "news": "newspaper", "reading": "book",
    "study": "graduationcap", "work": "briefcase", "team": "person.3", "marketing": "megaphone",
    "design": "paintbrush", "code": "chevron.left.forwardslash.chevron.right", "web": "globe",
    "launch": "airplane.departure", "security": "shield", "chart": "chart.line.uptrend.xyaxis",
    "money": "wallet.bifold", "invest": "banknote", "crypto": "bitcoinsign.circle", "shopping": "cart",
    "travel": "airplane", "car": "car", "events": "ticket", "home": "house",
    "family": "figure.and.child.holdinghands", "cooking": "frying.pan", "food": "fork.knife",
    "plants": "leaf", "nature": "tree", "music": "music.note", "photo": "camera", "gaming": "gamecontroller",
]
private let personaIconKeys = personaSymbols.map { $0.key }
func personaSymbol(_ icon: String?) -> String {
    guard let icon, icon.hasPrefix("hi:") else { return "theatermasks" }
    let key = icon.dropFirst(3)
    return personaSymbols.first { $0.key == key }?.value ?? "theatermasks"
}

private func commandFor(_ name: String) -> String {
    var out = ""
    for char in name.lowercased() {
        if (char.isLetter || char.isNumber) && char.isASCII { out.append(char) }
        else if !out.hasSuffix("-") { out.append("-") }
    }
    while out.hasPrefix("-") { out.removeFirst() }
    out = String(out.prefix(40))
    while out.hasSuffix("-") { out.removeLast() }
    return out
}

private func plural(_ count: Int, _ word: String) -> String { "\(count) \(word)\(count == 1 ? "" : "s")" }

private let personaStarter = """
## Role
The specialist's job and the result it is responsible for.

## Context and tools
What it needs to know and which connected apps or tools it should use.

## How it works
The steps it follows and how it checks the result.

## Boundaries
What it may do independently and what needs your approval.

## How it reports
The useful result, supporting evidence and any open work.

"""
