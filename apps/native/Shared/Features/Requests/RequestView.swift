import SwiftUI

/// T3 mobile `PendingUserInputCard`: requests that need the user dock above the composer instead of
/// scrolling away in the transcript. The collapsed bar keeps the conversation and the chat draft in
/// view; the expanded card is bounded by the room above the keyboard and scrolls inside itself.
/// Answers live in the store, so collapsing, paging or reopening never loses them.
struct RequestDock: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let requests: [DockedRequest]
    let maxHeight: CGFloat
    /// The main conversation can open a project worker's thread for context; a worker page passes nil.
    var openThread: ((WorkerReference, String) -> Void)? = nil
    /// A notification or link asks the dock to show this request key expanded.
    @Binding var focus: String?
    @State private var selectedID: String?
    @State private var collapsed: Set<String> = []
    @State private var sending: String?
    @State private var errors: [String: String] = [:]
    /// Collapsing keeps the expanded card's height until it has closed, so it closes in place.
    @State private var height: CGFloat = 0
    @State private var collapsing: Collapse?
    private struct Collapse {
        let id = UUID()
        let requestID: String
        let height: CGFloat
    }
    @FocusState private var answerFocus: String?

    private var current: DockedRequest? { requests.first { $0.id == selectedID } ?? requests.first }
    private var motion: Animation? { reduceMotion ? nil : .smooth(duration: 0.22) }

    var body: some View {
        let collapseID = collapsing?.id
        ZStack(alignment: .bottom) {
            if let current {
                if collapsed.contains(current.id) { bar(current) } else { card(current) }
            }
        }
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { height = $0 }
        .frame(minHeight: reduceMotion ? 0 : collapsing?.height ?? 0, alignment: .bottom)
        .task(id: collapseID) {
            guard let collapseID else { return }
            do { try await Task.sleep(for: .seconds(DockContraction.duration)) }
            catch { return }
            guard !Task.isCancelled, collapsing?.id == collapseID else { return }
            withAnimation(motion) { collapsing = nil }
        }
        .onChange(of: reduceMotion) { _, enabled in if enabled { collapsing = nil } }
        .onChange(of: current?.id) { _, id in
            if collapsing?.requestID != id { collapsing = nil }
        }
        .onChange(of: focus, initial: true) { _, _ in reveal() }
        .onChange(of: requests.map(\.id)) { _, _ in reveal() }
    }

    private func reveal() {
        guard let key = focus, let match = requests.first(where: { $0.request.key == key }) else { return }
        selectedID = match.id
        collapsing = nil
        collapsed.remove(match.id)
        focus = nil
    }

    private func setCollapsed(_ docked: DockedRequest, _ value: Bool) {
        if value { answerFocus = nil }
        withAnimation(motion) {
            collapsing = value && !reduceMotion ? Collapse(requestID: docked.id, height: height) : nil
            if value { collapsed.insert(docked.id) } else { collapsed.remove(docked.id) }
        }
    }

    private func page(_ step: Int) {
        guard let current, let index = requests.firstIndex(where: { $0.id == current.id }) else { return }
        let next = requests[(index + step + requests.count) % requests.count]
        answerFocus = nil
        withAnimation(motion) {
            selectedID = next.id
            collapsing = nil
            collapsed.remove(next.id)
        }
    }

    private func title(_ request: PendingRequest) -> String {
        request.kind == "permission" ? String(localized: "Approval needed") : String(localized: "Input needed")
    }

    private func summary(_ request: PendingRequest) -> String {
        if request.kind == "permission" { return request.heading }
        return request.questions?.first?.question ?? request.heading
    }

    // MARK: Collapsed

    private func bar(_ docked: DockedRequest) -> some View {
        let request = docked.request
        return Button { setCollapsed(docked, false) } label: {
            HStack(spacing: 8) {
                Image(systemName: request.kind == "permission" ? "hand.raised.fill" : "questionmark.bubble.fill")
                    .foregroundStyle(theme.waiting).accessibilityHidden(true)
                Text(summary(request)).font(.tot(.footnote, weight: .medium)).lineLimit(1)
                Spacer(minLength: 4)
                if requests.count > 1 {
                    Text("\(requests.count) waiting").font(.tot(.caption)).monospacedDigit().foregroundStyle(theme.mutedForeground)
                }
                Image(systemName: "chevron.up").imageScale(.small).foregroundStyle(theme.mutedForeground).accessibilityHidden(true)
            }
            .padding(.horizontal, 14).frame(maxWidth: .infinity, minHeight: 44).contentShape(.capsule)
        }
        .buttonStyle(.plain).foregroundStyle(theme.foreground)
        .glassEffect(.regular.interactive(), in: .capsule)
        .accessibilityLabel("\(title(request)), \(summary(request))")
        .accessibilityHint("Shows the request and your answers")
        .accessibilityIdentifier("tot.request-dock.bar")
        .transition(.asymmetric(insertion: .opacity, removal: .dockContraction))
    }

    // MARK: Expanded

    private func card(_ docked: DockedRequest) -> some View {
        let request = docked.request
        let answerable = valid(docked)
        return VStack(alignment: .leading, spacing: 8) {
            header(docked)
            BoundedHeight(limit: max(96, maxHeight - 150)) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if request.kind == "permission" {
                            if let detail = request.summary, detail != request.title, request.title != nil {
                                Text(detail).textSelection(.enabled)
                            }
                        } else if let questions = request.questions, !questions.isEmpty {
                            ForEach(questions) { question in questionView(question, docked, enabled: answerable) }
                        } else {
                            Text("Tot couldn’t load this question.").foregroundStyle(theme.mutedForeground)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .id(docked.id)
                }
                .scrollBounceBehavior(.basedOnSize)
                .scrollDismissesKeyboard(.interactively)
            }
            if let problem = errors[docked.id] ?? request.error {
                Text(problem).font(.tot(.footnote)).foregroundStyle(theme.destructive).lineLimit(3)
            } else if let note = note(docked, valid: answerable) {
                Text(note).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
            } else if store.requestDraftOutdated(request) {
                Text("These questions changed. Review them before answering.").font(.tot(.footnote)).foregroundStyle(theme.waiting)
            }
            actions(docked, valid: answerable)
        }
        .font(.tot(.subheadline))
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.card, in: .rect(cornerRadius: 20))
        .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(theme.border).allowsHitTesting(false) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.request." + request.key)
        .transition(.asymmetric(insertion: .move(edge: .bottom).combined(with: .opacity), removal: .dockContraction))
    }

    private func header(_ docked: DockedRequest) -> some View {
        let request = docked.request
        let heading = request.kind == "permission" ? request.heading
            : request.title ?? request.projectTitle ?? store.nickname
        return HStack(spacing: 0) {
            Button { setCollapsed(docked, true) } label: {
                HStack(spacing: 6) {
                    Image(systemName: request.kind == "permission" ? "hand.raised.fill" : "questionmark.bubble.fill")
                        .foregroundStyle(theme.waiting).accessibilityHidden(true)
                    Text(heading).font(.tot(.footnote, weight: .semibold))
                        .foregroundStyle(theme.foreground).lineLimit(1)
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Collapses the request and keeps your answers")
            .accessibilityIdentifier("tot.request-dock.collapse")
            if requests.count > 1, let index = requests.firstIndex(where: { $0.id == docked.id }) {
                headerButton("Previous request", icon: "chevron.left") { page(-1) }
                Text("\(index + 1) of \(requests.count)").font(.tot(.caption2)).monospacedDigit()
                    .fixedSize().foregroundStyle(theme.mutedForeground)
                headerButton("Next request", icon: "chevron.right") { page(1) }
            }
            headerButton("Collapse request", icon: "chevron.down") { setCollapsed(docked, true) }
        }
        .foregroundStyle(theme.mutedForeground)
    }

    private func headerButton(_ title: LocalizedStringKey, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 12, weight: .semibold))
                .frame(width: 44, height: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(title))
    }

    private func questionView(_ question: PendingRequest.Question, _ docked: DockedRequest, enabled: Bool) -> some View {
        let request = docked.request
        let draft = store.requestDraft(for: request)
        let field = docked.id + "\u{1F}" + question.id
        let options = question.options ?? []
        let hasChoice = options.contains { draft.isSelected(question, $0) }
        let placeholder: LocalizedStringKey = hasChoice ? "Type to replace your choice"
            : !options.isEmpty ? "Or type your own answer"
            : question.required == false ? "Your answer (optional)" : "Your answer"
        return VStack(alignment: .leading, spacing: 6) {
            Text(question.question).font(.tot(.body, weight: .semibold)).textSelection(.enabled)
                .accessibilityAddTraits(.isHeader)
            if question.multiSelect == true {
                Text("Select all that apply.").font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
            }
            if !options.isEmpty {
                VStack(spacing: 1) {
                    ForEach(options, id: \.self) { option in
                        let selected = draft.isSelected(question, option)
                        Button {
                            store.updateRequestDraft(request) { $0.toggle(question, option) }
                            errors[docked.id] = nil
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 9) {
                                Image(systemName: question.multiSelect == true ? (selected ? "checkmark.square.fill" : "square")
                                                                               : (selected ? "checkmark.circle.fill" : "circle"))
                                    .foregroundStyle(selected ? theme.foreground : theme.mutedForeground)
                                    .accessibilityHidden(true)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(option.label).font(.tot(.subheadline, weight: .medium))
                                    if let detail = option.description, detail != option.label {
                                        Text(detail).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                                    }
                                }
                            }
                            .padding(.horizontal, 8).padding(.vertical, 5)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .background(selected ? theme.muted : .clear, in: .rect(cornerRadius: 10))
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
            }
            if question.allowCustomAnswer != false {
                TextField(placeholder, text: Binding(
                    get: { store.requestDraft(for: request).text(question) },
                    set: { value in store.updateRequestDraft(request) { $0.setText(question, value) }; errors[docked.id] = nil }
                ), axis: .vertical)
                .lineLimit(1...4)
                .focused($answerFocus, equals: field)
                .padding(.horizontal, 10).padding(.vertical, 8)
                .frame(minHeight: 44)
                .background(theme.background, in: .rect(cornerRadius: 10))
                .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(theme.border).allowsHitTesting(false) }
                .accessibilityLabel("Answer to \(question.question)")
                .accessibilityIdentifier("tot.request-answer." + question.id)
            }
        }
        .disabled(!enabled)
    }

    @ViewBuilder
    private func actions(_ docked: DockedRequest, valid: Bool) -> some View {
        if docked.request.kind == "permission" {
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button("Decline", role: .destructive) { submit(docked, decision: "decline") }
                    .buttonStyle(.bordered).disabled(!valid)
                Button("Approve once") { submit(docked, decision: "accept") }
                    .buttonStyle(.borderedProminent).tint(Color(uiColor: .label)).foregroundStyle(Color(uiColor: .systemBackground))
                    .disabled(!valid)
            }
            .font(.tot(.subheadline, weight: .medium))
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    threadButton(docked)
                    Spacer(minLength: 0)
                    answerButton(docked, valid: valid)
                }
                VStack(alignment: .trailing, spacing: 4) {
                    threadButton(docked)
                    answerButton(docked, valid: valid)
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
            .font(.tot(.subheadline, weight: .medium))
        }
    }

    @ViewBuilder
    private func threadButton(_ docked: DockedRequest) -> some View {
        if let openThread, docked.worker, let worker = docked.request.workerReference {
            Button { answerFocus = nil; openThread(worker, docked.request.key) } label: {
                Text("Open thread").frame(minHeight: 44)
            }
            .buttonStyle(.plain).foregroundStyle(theme.mutedForeground)
        }
    }

    private func answerButton(_ docked: DockedRequest, valid: Bool) -> some View {
        let request = docked.request
        let ready = request.answers(store.requestDraft(for: request), worker: docked.worker) != nil
        let isSending = sending == docked.id || request.responding == true
        return Button {
            submit(docked)
        } label: {
            Text("Send answer")
                .opacity(isSending ? 0 : 1)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .overlay {
                    if isSending {
                        ProgressView().controlSize(.small).tint(Color(uiColor: .systemBackground))
                            .accessibilityHidden(true)
                    }
                }
                .foregroundStyle(Color(uiColor: .systemBackground))
                .background(Color(uiColor: .label), in: Capsule())
                .opacity(valid && ready || isSending ? 1 : 0.45)
                .frame(minHeight: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!valid || !ready)
        .accessibilityLabel("Send answer")
        .accessibilityValue(isSending ? "Answer pending" : "")
        .accessibilityIdentifier("tot.request-dock.send")
    }

    private func valid(_ docked: DockedRequest) -> Bool {
        let request = docked.request
        guard request.status == "pending", request.responding != true,
              request.kind == "permission" || request.questions?.isEmpty == false,
              docked.worker ? request.schemaHash != nil : request.live == true else { return false }
        return store.phase == "Connected" && !store.restoredSnapshot && store.connection?.canAnswer == true
            && sending == nil && !store.attempted(request)
    }

    private func note(_ docked: DockedRequest, valid: Bool) -> String? {
        guard !valid, sending == nil else { return nil }
        let request = docked.request
        if request.responding == true { return nil }
        if store.attempted(request) { return String(localized: "Waiting for the host to confirm the response.") }
        if store.phase != "Connected" || store.restoredSnapshot { return String(localized: "Reconnect to answer this request.") }
        if store.connection?.canAnswer != true { return String(localized: "This device can view this request but can’t answer it.") }
        if request.kind != "permission", request.questions?.isEmpty != false { return nil }
        return String(localized: "Waiting for the host to verify this request.")
    }

    private func submit(_ docked: DockedRequest, decision: String? = nil) {
        guard valid(docked) else { return }
        let request = docked.request
        var answers: [String: Any] = [:]
        if decision == nil {
            guard let built = request.answers(store.requestDraft(for: request), worker: docked.worker) else { return }
            answers = built
        }
        answerFocus = nil
        sending = docked.id; errors[docked.id] = nil
        Task {
            defer { sending = nil }
            do { try await store.answer(request, worker: docked.worker, decision: decision, answers: answers) }
            catch { errors[docked.id] = error.localizedDescription }
        }
    }
}

/// Takes its content's ideal height up to `limit`: a short request stays compact, a long one scrolls.
private struct BoundedHeight: Layout {
    var limit: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let content = subviews.first else { return .zero }
        let ideal = content.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
        return CGSize(width: proposal.width ?? ideal.width, height: min(ideal.height, limit))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}
