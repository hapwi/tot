import SwiftUI

struct RequestView: View {
    @Environment(TotStore.self) private var store
    @Environment(\.dismiss) private var dismiss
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
        return store.connection?.canAnswer == true && !sending && !sent && !store.attempted(request)
    }
    private var complete: Bool {
        (request.questions ?? []).allSatisfy { question in
            question.required == false || !(selected[question.id] ?? []).isEmpty || !(text[question.id] ?? question.initialAnswer ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    var body: some View {
        Form {
            Section {
                Text(request.heading).textSelection(.enabled)
                if let project = request.projectTitle { Text(project).font(.tot(.footnote)).foregroundStyle(.secondary) }
                if let problem = request.error { Text(problem).font(.tot(.footnote)).foregroundStyle(.red) }
                if !valid { Text(sent ? "Answer sent. Waiting for backend acknowledgement." : "This request is no longer live, or an answer needs reconciliation. Refresh on the host before retrying.").font(.tot(.footnote)).foregroundStyle(.secondary) }
            }
            if request.kind == "permission" {
                Section("Permission") {
                    Button("Approve once") { submit(decision: "accept") }.disabled(!valid)
                    Button("Decline", role: .destructive) { submit(decision: "decline") }.disabled(!valid)
                }
            } else {
                ForEach(request.questions ?? []) { question in
                    Section(question.header ?? "Question") {
                        Text(question.question).textSelection(.enabled)
                        ForEach(question.options ?? [], id: \.self) { option in
                            Button {
                                var values = selected[question.id] ?? []
                                if question.multiSelect == true {
                                    if values.contains(option.answer) { values.remove(option.answer) } else { values.insert(option.answer) }
                                } else { values = [option.answer] }
                                selected[question.id] = values; text[question.id] = ""
                            } label: {
                                HStack(alignment: .top) {
                                    Image(systemName: (selected[question.id] ?? []).contains(option.answer) ? "checkmark.circle.fill" : "circle")
                                    VStack(alignment: .leading) {
                                        Text(option.label)
                                        if let detail = option.description { Text(detail).font(.tot(.caption)).foregroundStyle(.secondary) }
                                    }
                                }.frame(minHeight: 44)
                            }.buttonStyle(.plain).disabled(!valid)
                        }
                        if question.allowCustomAnswer != false {
                            TextField("Your answer", text: Binding(get: { text[question.id] ?? question.initialAnswer ?? "" }, set: {
                                text[question.id] = String($0.prefix(24000)); selected[question.id] = []
                            }), axis: .vertical).lineLimit(3...8).disabled(!valid)
                        }
                    }
                }
                Section { Button("Send answer") { submit() }.disabled(!valid || !complete) }
            }
            if let error { Section { Text(error).foregroundStyle(.red) } }
        }
        .formStyle(.grouped)
        .navigationTitle("Decision").inlineNavigationTitle()
        .toolbar { Button("Close") { dismiss() } }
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
