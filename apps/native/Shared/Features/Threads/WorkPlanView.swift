import SwiftUI

struct PhoneWorkPlan: Decodable, Sendable {
    let revision: String
    let items: [Step]

    var hasOpenSteps: Bool { items.contains { !["done", "cancelled"].contains($0.state) } }

    struct Step: Decodable, Sendable, Identifiable {
        let id, title, state: String
        let attempt: Int
        let dependencies, waitingFor, actions: [String]
        let workers: [Worker]

        var status: String {
            switch state {
            case "done": "Verified"
            case "cancelled": "Cancelled"
            case "approval": "Needs your go-ahead"
            case "review": "Review result"
            case "blocked": "Blocked"
            case "waiting": "Waiting"
            case "running": "Working"
            case "ready": "Ready"
            case "shipment": "Awaiting shipment"
            case "stopped": "Stopped"
            case "incomplete": "Handoff incomplete"
            default: "On hold"
            }
        }
    }

    struct Worker: Decodable, Sendable, Identifiable {
        let threadId, runId, projectId, status: String
        let verdict, reason: String?
        var id: String { runId }
    }

    func dependencies(for step: Step) -> String? {
        let waiting = !step.waitingFor.isEmpty
        let ids = waiting ? step.waitingFor : step.dependencies
        guard !ids.isEmpty else { return nil }
        let names = ids.map { id in items.first { $0.id == id }?.title ?? id }
        return (waiting ? "Waiting for " : "After ") + names.joined(separator: ", ")
    }
}

struct WorkPlanView: View {
    let plan: PhoneWorkPlan
    let environment: String
    @Environment(TotStore.self) private var store
    @State private var expanded = false
    @State private var details: Detail?
    @State private var pending: Change?
    @State private var confirming = false
    @State private var busy: String?
    @State private var errorMessage: String?

    private struct Detail: Decodable, Sendable {
        let kind, id, revision, request, criteria: String
        let projects: [String]
    }

    private struct Receipt: Decodable, Sendable {
        let kind, id, action, revision: String
    }

    private enum Action: String {
        case pause = "plan-pause"
        case resume = "plan-resume"
        case proceed = "plan-continue"
        case retry = "plan-retry"
        case cancel = "plan-cancel"
        case accept = "plan-accept"

        var label: String {
            switch self {
            case .pause: "Pause"
            case .resume: "Resume"
            case .proceed: "Continue"
            case .retry: "Retry step"
            case .cancel: "Cancel step"
            case .accept: "Accept result"
            }
        }

        var explanation: String {
            switch self {
            case .pause: "Hold this step before it starts. Independent work can continue."
            case .resume: "Restore the previous approval and dependency requirements."
            case .proceed: "Tot can start this step when its prerequisites are verified."
            case .retry: "Check partial work first. Tot will retry this step with the previous attempt as context."
            case .cancel: "Cancel this queued step. Explicit dependents will keep waiting."
            case .accept: "Confirm you reviewed the result against the finish criteria. Dependent work can start."
            }
        }
    }

    private struct Change {
        let step: PhoneWorkPlan.Step
        let revision: String
        let action: Action
    }

    private var canManage: Bool {
        store.connection?.fullControl == true && store.personaEnvironment == environment &&
            store.phoneWorkPlan?.revision == plan.revision
    }

    var body: some View {
        let done = plan.items.filter { $0.state == "done" }.count
        DisclosureGroup(isExpanded: $expanded) {
            ForEach(plan.items) { step in
                stepRow(step)
                ForEach(step.workers) { worker in workerLink(worker, step: step) }
                if canManage, let details, details.id == step.id, details.revision == plan.revision {
                    inspector(step, detail: details)
                }
            }
        } label: {
            VStack(alignment: .leading) {
                Text("Work plan").font(.headline)
                Text("\(done) of \(plan.items.count) verified").font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .onChange(of: plan.revision) { _, _ in clearDetails() }
        .onChange(of: canManage) { _, allowed in if !allowed { clearDetails() } }
        .onChange(of: expanded) { _, open in if !open { clearDetails() } }
        .confirmationDialog(pending?.step.title ?? "Work plan", isPresented: $confirming,
                            titleVisibility: .visible, presenting: pending) { change in
            Button(change.action.label, role: change.action == .cancel ? .destructive : nil) {
                Task { await perform(change.step, revision: change.revision, action: change.action) }
            }
            Button("Back", role: .cancel) {}
        } message: { change in
            Text(change.action.explanation)
        }
        if let errorMessage { Text(errorMessage).foregroundStyle(.red) }
    }

    private func stepRow(_ step: PhoneWorkPlan.Step) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text(step.title).font(.headline)
                Text(step.status).font(.subheadline)
                if step.attempt > 1 { Text("Attempt \(step.attempt)").font(.caption) }
                if let dependencies = plan.dependencies(for: step) {
                    Text(dependencies).font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            if busy == step.id {
                ProgressView().accessibilityLabel("Checking \(step.title)")
            } else if canManage {
                let open = details?.id == step.id
                Button(open ? "Close" : "Details") {
                    if open { clearDetails() }
                    else { Task { await perform(step, revision: plan.revision) } }
                }
                .buttonStyle(.borderless)
                .disabled(busy != nil)
                .accessibilityHint(step.title)
            }
        }
    }

    private func workerLink(_ worker: PhoneWorkPlan.Worker, step: PhoneWorkPlan.Step) -> some View {
        let project = store.flightProjectName(worker.projectId)
        let target = WorkerReference(threadId: worker.threadId, environmentId: environment, title: step.title,
                                     status: worker.status, projectTitle: project)
        return NavigationLink(value: target) {
            VStack(alignment: .leading) {
                Text("\(project ?? "Worker") · \(worker.verdict ?? worker.status)")
                if let reason = worker.reason { Text(reason).font(.caption).foregroundStyle(.secondary) }
            }
        }
    }

    private func inspector(_ step: PhoneWorkPlan.Step, detail: Detail) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if !detail.projects.isEmpty { Text(detail.projects.joined(separator: ", ")).font(.headline) }
            Text(detail.request).textSelection(.enabled)
            Text("Finish criteria").font(.headline)
            Text(detail.criteria).textSelection(.enabled)
            ForEach(step.actions, id: \.self) { key in
                if let action = Action(rawValue: key) {
                    Button(action.label, role: action == .cancel ? .destructive : nil) {
                        pending = Change(step: step, revision: detail.revision, action: action)
                        confirming = true
                    }
                    .buttonStyle(.bordered)
                    .disabled(busy != nil)
                }
            }
        }
    }

    private func clearDetails() {
        details = nil
        confirming = false
        pending = nil
    }

    private func perform(_ step: PhoneWorkPlan.Step, revision: String, action: Action? = nil) async {
        guard busy == nil, canManage, expanded, plan.revision == revision, let api = store.api else { return }
        if let action {
            guard step.actions.contains(action.rawValue), details?.id == step.id, details?.revision == revision else { return }
        }
        busy = step.id
        errorMessage = nil
        clearDetails()
        defer { busy = nil }
        let request = ["action": action?.rawValue ?? "plan-inspect", "environmentId": environment,
                       "id": step.id, "revision": revision]
        do {
            if let action {
                let result: Receipt = try await api.postResult("/api/in-flight", request)
                guard result.kind == "plan-updated", result.id == step.id, result.revision == revision,
                      result.action == action.rawValue else { throw TotError.message("The host did not confirm this change.") }
            } else {
                let result: Detail = try await api.postResult("/api/in-flight", request)
                guard result.kind == "plan-detail", result.id == step.id, result.revision == revision else {
                    throw TotError.message("The step changed. Check the current plan.")
                }
                guard store.api === api, canManage, expanded else { return }
                details = result
                return
            }
        } catch {
            guard store.api === api else { return }
            errorMessage = error.localizedDescription
        }
        guard store.api === api, store.personaEnvironment == environment else { return }
        await store.refreshPhoneActivity(forDrawer: true)
    }
}
