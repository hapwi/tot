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
    @State private var collapseFloor: CGFloat = 0
    @FocusState private var answerFocus: String?

    private var current: DockedRequest? { requests.first { $0.id == selectedID } ?? requests.first }
    private var motion: Animation? { reduceMotion ? nil : .smooth(duration: 0.22) }

    var body: some View {
        ZStack(alignment: .bottom) {
            if let current {
                if collapsed.contains(current.id) { bar(current) } else { card(current) }
            }
        }
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { height = $0 }
        .frame(minHeight: collapseFloor, alignment: .bottom)
        .onChange(of: focus, initial: true) { _, _ in reveal() }
        .onChange(of: requests.map(\.id)) { _, _ in reveal() }
    }

    private func reveal() {
        guard let key = focus, let match = requests.first(where: { $0.request.key == key }) else { return }
        selectedID = match.id
        collapsed.remove(match.id)
        focus = nil
    }

    private func setCollapsed(_ docked: DockedRequest, _ value: Bool) {
        if value { answerFocus = nil }
        withAnimation(motion) {
            if value, motion != nil { collapseFloor = height }
            if value { collapsed.insert(docked.id) } else { collapsed.remove(docked.id) }
        }
        guard value, motion != nil else { return }
        Task {
            try? await Task.sleep(for: .seconds(DockContraction.duration))
            withAnimation(motion) { collapseFloor = 0 }
        }
    }

    private func page(_ step: Int) {
        guard let current, let index = requests.firstIndex(where: { $0.id == current.id }) else { return }
        let next = requests[(index + step + requests.count) % requests.count]
        answerFocus = nil
        withAnimation(motion) { selectedID = next.id; collapsed.remove(next.id) }
    }

    private func title(_ request: PendingRequest) -> String {
        request.kind == "permission" ? String(localized: "Approval needed") : String(localized: "Input needed")
    }

    private func summary(_ request: PendingRequest) -> String {
        if request.kind == "permission" { return request.heading }
        let count = request.questions?.count ?? 0
        return count == 1 ? String(localized: "1 question") : String(localized: "\(count) questions")
    }

    // MARK: Collapsed

    private func bar(_ docked: DockedRequest) -> some View {
        let request = docked.request
        return Button { setCollapsed(docked, false) } label: {
            HStack(spacing: 8) {
                Image(systemName: request.kind == "permission" ? "hand.raised.fill" : "questionmark.bubble.fill")
                    .foregroundStyle(theme.waiting).accessibilityHidden(true)
                Text(title(request)).font(.tot(.footnote, weight: .semibold))
                Text(summary(request)).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground).lineLimit(1)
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
        return VStack(alignment: .leading, spacing: 10) {
            header(docked)
            BoundedHeight(limit: max(96, maxHeight - 150)) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        if let detail = request.summary, detail != request.title, request.title != nil {
                            Text(detail).textSelection(.enabled)
                        }
                        if let problem = request.error { Text(problem).foregroundStyle(theme.destructive) }
                        if store.requestDraftOutdated(request) {
                            Text("These questions changed. Review them before answering.").foregroundStyle(theme.waiting)
                        }
                        if request.kind != "permission" {
                            ForEach(request.questions ?? []) { question in questionView(question, docked, enabled: answerable) }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .scrollBounceBehavior(.basedOnSize)
                .scrollDismissesKeyboard(.interactively)
            }
            actions(docked, valid: answerable)
            if let note = note(docked, valid: answerable) {
                Text(note).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
            }
            if let error = errors[docked.id] { Text(error).font(.tot(.footnote)).foregroundStyle(theme.destructive) }
        }
        .font(.tot(.subheadline))
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.card, in: .rect(cornerRadius: 20))
        .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(theme.border) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tot.request." + request.key)
        .transition(.asymmetric(insertion: .move(edge: .bottom).combined(with: .opacity), removal: .dockContraction))
    }

    private func header(_ docked: DockedRequest) -> some View {
        let request = docked.request
        return HStack(alignment: .top, spacing: 6) {
            Button { setCollapsed(docked, true) } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title(request).uppercased()).font(.tot(.caption2, weight: .semibold)).tracking(0.8)
                        .foregroundStyle(theme.waiting)
                    Text(request.title ?? (request.kind == "permission" ? request.heading : request.questions?.first?.header ?? request.heading))
                        .font(.tot(.headline)).foregroundStyle(theme.foreground).lineLimit(2).multilineTextAlignment(.leading)
                    if docked.worker, let project = request.projectTitle {
                        Text(project).font(.tot(.caption)).foregroundStyle(theme.mutedForeground).lineLimit(1)
                    } else if request.blocking == false {
                        Text("\(store.nickname) keeps working while this waits").font(.tot(.caption)).foregroundStyle(theme.mutedForeground)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Collapses the request and keeps your answers")
            .accessibilityIdentifier("tot.request-dock.collapse")
            if requests.count > 1, let index = requests.firstIndex(where: { $0.id == docked.id }) {
                Button("Previous request", systemImage: "chevron.left") { page(-1) }.labelStyle(.iconOnly).frame(width: 36, height: 36)
                Text("\(index + 1) of \(requests.count)").font(.tot(.caption)).monospacedDigit().foregroundStyle(theme.mutedForeground)
                    .frame(minHeight: 36)
                Button("Next request", systemImage: "chevron.right") { page(1) }.labelStyle(.iconOnly).frame(width: 36, height: 36)
            }
            Button("Collapse request", systemImage: "chevron.down") { setCollapsed(docked, true) }
                .labelStyle(.iconOnly).font(.system(size: 13, weight: .semibold))
                .frame(width: 32, height: 32).background(theme.muted, in: .circle)
                .frame(width: 36, height: 36)
        }
        .foregroundStyle(theme.mutedForeground)
    }

    private func questionView(_ question: PendingRequest.Question, _ docked: DockedRequest, enabled: Bool) -> some View {
        let request = docked.request
        let draft = store.requestDraft(for: request)
        let field = docked.id + "\u{1F}" + question.id
        return VStack(alignment: .leading, spacing: 8) {
            if let header = question.header, header != request.title {
                Text(header.uppercased()).font(.tot(.caption2, weight: .semibold)).tracking(0.6).foregroundStyle(theme.mutedForeground)
            }
            Text(question.question).font(.tot(.body, weight: .medium)).textSelection(.enabled)
            ForEach(question.options ?? [], id: \.self) { option in
                let selected = draft.isSelected(question, option)
                Button {
                    store.updateRequestDraft(request) { $0.toggle(question, option) }
                    errors[docked.id] = nil
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Image(systemName: question.multiSelect == true ? (selected ? "checkmark.square.fill" : "square")
                                                                       : (selected ? "checkmark.circle.fill" : "circle"))
                            .foregroundStyle(selected ? theme.foreground : theme.mutedForeground)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.label).font(.tot(.subheadline, weight: .medium))
                            if let detail = option.description, detail != option.label {
                                Text(detail).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 10)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .background(selected ? theme.muted : .clear, in: .rect(cornerRadius: 14))
                    .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(selected ? theme.foreground.opacity(0.5) : theme.border) }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityHint(question.multiSelect == true ? "Choose any that apply" : "Choose one")
            }
            if question.allowCustomAnswer != false {
                TextField((question.options ?? []).isEmpty ? "Your answer" : "Or type your own answer", text: Binding(
                    get: { store.requestDraft(for: request).text(question) },
                    set: { value in store.updateRequestDraft(request) { $0.setText(question, value) }; errors[docked.id] = nil }
                ), axis: .vertical)
                .lineLimit(1...6)
                .focused($answerFocus, equals: field)
                .padding(.horizontal, 12).padding(.vertical, 10)
                .background(theme.background, in: .rect(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(theme.border) }
                .accessibilityLabel("Answer to \(question.question)")
                .accessibilityIdentifier("tot.request-answer." + question.id)
            }
        }
        .disabled(!enabled)
    }

    @ViewBuilder
    private func actions(_ docked: DockedRequest, valid: Bool) -> some View {
        let request = docked.request
        HStack(spacing: 8) {
            if openThread != nil, docked.worker, let worker = request.workerReference {
                Button("Open thread") { answerFocus = nil; openThread?(worker, request.key) }
                    .buttonStyle(.bordered).accessibilityHint("Opens the project thread that asked")
            }
            Spacer(minLength: 0)
            if request.kind == "permission" {
                Button("Decline", role: .destructive) { submit(docked, decision: "decline") }
                    .buttonStyle(.bordered).disabled(!valid)
                Button("Approve once") { submit(docked, decision: "accept") }
                    .buttonStyle(.borderedProminent).tint(Color(uiColor: .label)).foregroundStyle(Color(uiColor: .systemBackground))
                    .disabled(!valid)
            } else {
                let ready = request.answers(store.requestDraft(for: request), worker: docked.worker) != nil
                Button {
                    submit(docked)
                } label: {
                    HStack(spacing: 6) {
                        if sending == docked.id { ProgressView().controlSize(.small) }
                        Text("Send answer")
                    }
                }
                .buttonStyle(.borderedProminent).tint(Color(uiColor: .label)).foregroundStyle(Color(uiColor: .systemBackground))
                .disabled(!valid || !ready)
                .accessibilityIdentifier("tot.request-dock.send")
            }
        }
        .font(.tot(.subheadline, weight: .medium))
        .controlSize(.regular)
    }

    private func valid(_ docked: DockedRequest) -> Bool {
        let request = docked.request
        guard request.status == "pending", docked.worker ? request.schemaHash != nil : request.live == true else { return false }
        return store.phase == "Connected" && !store.restoredSnapshot && store.connection?.canAnswer == true
            && sending == nil && !store.attempted(request)
    }

    private func note(_ docked: DockedRequest, valid: Bool) -> String? {
        guard !valid, sending != docked.id else { return nil }
        if store.attempted(docked.request) { return String(localized: "Answer submitted. Check the host for its receipt.") }
        if store.connection?.canAnswer != true { return String(localized: "This device has read-only access to this request.") }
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
