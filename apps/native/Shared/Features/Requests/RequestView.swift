import SwiftUI

struct RequestView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    let request: PendingRequest
    let worker: Bool
    @State private var text: [String: String] = [:]
    @State private var selected: [String: Set<String>] = [:]
    @State private var sending = false
    @State private var error: String?
    @State private var sent = false

    private var current: PendingRequest? {
        (worker ? store.workerRequests : store.coordinatorRequests).first { $0.key == request.key }
    }
    private var valid: Bool {
        guard let current, current.status == "pending", current.schemaHash == request.schemaHash,
              (worker ? current.schemaHash != nil : current.live == true) else { return false }
        return store.phase == "Connected" && !store.restoredSnapshot && store.connection?.canAnswer == true && !sending && !sent && !store.attempted(request)
    }
    private var complete: Bool {
        (request.questions ?? []).allSatisfy { question in
            question.required == false || !(selected[question.id] ?? []).isEmpty || !(text[question.id] ?? question.initialAnswer ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(request.kind == "permission" ? "Permission requested" : "Question for you",
                  systemImage: request.kind == "permission" ? "hand.raised" : "text.bubble")
                .font(.tot(.footnote, weight: .medium)).foregroundStyle(theme.mutedForeground)
            if let heading = request.title ?? request.summary, heading != request.questions?.first?.question {
                Text(heading).font(.tot(.headline)).textSelection(.enabled)
            }
            if let detail = request.summary, detail != request.title, request.title != nil { Text(detail).textSelection(.enabled) }
            if let problem = request.error { Text(problem).foregroundStyle(theme.destructive) }
            if request.kind == "permission" {
                ViewThatFits(in: .horizontal) {
                    HStack { permissionButtons }
                    VStack(alignment: .leading) { permissionButtons }
                }
            } else {
                ForEach(request.questions ?? []) { question in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(question.question).font(.tot(.body, weight: .medium)).textSelection(.enabled)
                        ForEach(question.options ?? [], id: \.self) { option in
                            Button {
                                var values = selected[question.id] ?? []
                                if question.multiSelect == true {
                                    if values.contains(option.answer) { values.remove(option.answer) } else { values.insert(option.answer) }
                                } else { values = [option.answer] }
                                selected[question.id] = values; text[question.id] = ""
                            } label: {
                                HStack(alignment: .firstTextBaseline) {
                                    Image(systemName: (selected[question.id] ?? []).contains(option.answer) ? "checkmark.circle.fill" : "circle")
                                    VStack(alignment: .leading) {
                                        Text(option.label)
                                        if let detail = option.description { Text(detail).font(.tot(.footnote)).foregroundStyle(theme.mutedForeground) }
                                    }
                                }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
                            }.buttonStyle(.plain).accessibilityAddTraits((selected[question.id] ?? []).contains(option.answer) ? .isSelected : [])
                        }
                        if question.allowCustomAnswer != false {
                            TextField("Your answer", text: Binding(get: { text[question.id] ?? question.initialAnswer ?? "" }, set: {
                                text[question.id] = String($0.prefix(24000)); selected[question.id] = []
                            }), axis: .vertical).lineLimit(1...8).textFieldStyle(.roundedBorder)
                        }
                    }.disabled(!valid)
                }
                Button("Send answer") { submit() }.buttonStyle(.borderedProminent).tint(Color(uiColor: .label)).foregroundStyle(Color(uiColor: .systemBackground)).disabled(!valid || !complete)
            }
            if !valid {
                Text(sent || store.attempted(request) ? "Answer submitted. Check the host for its receipt." :
                     store.connection?.canAnswer != true ? "This device has read-only access to this request." : "Waiting for the host to verify this request.")
                    .font(.footnote).foregroundStyle(theme.mutedForeground)
            }
            if let error { Text(error).foregroundStyle(theme.destructive) }
        }
        .font(.tot(.subheadline)).frame(maxWidth: .infinity, alignment: .leading).padding(16)
        .background(theme.card, in: .rect(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(theme.border) }
        .accessibilityIdentifier("tot.request." + request.key)
    }

    @ViewBuilder private var permissionButtons: some View {
        Button("Approve once") { submit(decision: "accept") }.buttonStyle(.borderedProminent).tint(Color(uiColor: .label)).foregroundStyle(Color(uiColor: .systemBackground)).disabled(!valid)
        Button("Decline", role: .destructive) { submit(decision: "decline") }.buttonStyle(.bordered).disabled(!valid)
    }

    private func submit(decision: String? = nil) {
        guard valid else { return }
        var answers: [String: Any] = [:]
        for question in request.questions ?? [] {
            let choices = (question.options ?? []).map(\.answer).filter { selected[question.id]?.contains($0) == true }
            let custom = text[question.id] ?? question.initialAnswer ?? ""
            let values = choices.isEmpty ? [custom] : choices
            if worker {
                if question.required == false && choices.isEmpty && custom.isEmpty { continue }
                answers[question.id] = question.multiSelect == true && !choices.isEmpty ? choices : values.joined(separator: "\n") as Any
            } else { answers[question.id] = ["answers": values] }
        }
        sending = true
        Task {
            defer { sending = false }
            do { try await store.answer(request, worker: worker, decision: decision, answers: answers); sent = true }
            catch { self.error = error.localizedDescription }
        }
    }
}
