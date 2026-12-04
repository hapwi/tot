import SwiftUI

struct ComposerActivity {
    var working = false
    var sending = false
    var workers: [WorkerReference] = []
    var children: [ConversationWindow.Child] = []

    var count: Int { workers.count + children.count }
    var visible: Bool { working || sending || count > 0 }
    var workerCount: String { "\(count) \(count == 1 ? "worker" : "workers")" }
    var title: String { working ? "Working" : sending ? "Sending…" : "\(workerCount) in progress" }
    var detail: String? { count > 0 && (working || sending) ? workerCount : nil }
}

struct AgentsBar: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(PhoneAppearance.motion) private var motion = true
    var channel: TotStore.PhoneChannel? = nil
    var threadId: String? = nil
    var submitting = false
    var openProject: ((ProjectActivity) -> Void)? = nil
    @ScaledMetric(relativeTo: .footnote) private var cardHeight: CGFloat = 44
    @State private var showDetails = false

    var body: some View {
        let activity = store.composerActivity(channel: channel, threadId: threadId, submitting: submitting)
        DockSlot(present: activity.visible,
                 insertion: reduceMotion ? .identity : .opacity,
                 removal: reduceMotion ? .identity : .opacity) {
            Group {
                if activity.count > 0 {
                    Button {
                        if let openProject, let group = soleProject(for: activity) { openProject(group) }
                        else { showDetails = true }
                    } label: { content(activity) }
                        .buttonStyle(.plain)
                        .accessibilityHint("Shows active workers")
                } else {
                    content(activity)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(activity.title)
                }
            }
            .accessibilityIdentifier("tot.composer-activity")
        }
        .sheet(isPresented: $showDetails) {
            NavigationStack {
                List {
                    if activity.count == 0 {
                        Text("No workers in progress").foregroundStyle(theme.mutedForeground)
                    }
                    ForEach(activity.workers) { worker in
                        NavigationLink(value: worker) {
                            Text(worker.title).font(.tot(.subheadline))
                        }
                    }
                    ForEach(activity.children) { child in
                        if let id = child.childThreadId, let environment = store.personaEnvironment {
                            NavigationLink(value: WorkerReference(threadId: id, environmentId: environment,
                                                                  title: child.title, status: child.status)) {
                                Text(child.title).font(.tot(.subheadline))
                            }
                        } else {
                            Text(child.title).font(.tot(.subheadline))
                        }
                    }
                    let active = Set(activity.workers.map(\.id))
                    let groups = channel == nil ? store.projectActivity.filter { group in
                        group.agents.contains { active.contains($0.reference.id) } ||
                            group.bot?.workers.contains { worker in
                                activity.workers.contains { $0.threadId == worker.id && $0.environmentId == group.environmentId }
                            } == true
                    } : []
                    if !groups.isEmpty {
                        Section("Projects") {
                            ForEach(groups) { group in
                                NavigationLink(group.project ?? "Project") { ProjectActivityView(group: group) }
                            }
                        }
                    }
                }
                .phoneListSurface().navigationTitle("Workers in progress").inlineNavigationTitle()
                .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { showDetails = false } } }
            }
            .sheetSizing()
        }
    }

    private func soleProject(for activity: ComposerActivity) -> ProjectActivity? {
        guard channel == nil, activity.children.isEmpty else { return nil }
        return store.projectActivity.first { group in
            activity.workers.allSatisfy { worker in
                worker.environmentId == group.environmentId &&
                    (group.agents.contains { $0.threadId == worker.threadId } ||
                     group.bot?.workers.contains { $0.id == worker.threadId } == true)
            }
        }
    }

    private func content(_ activity: ComposerActivity) -> some View {
        HStack(spacing: 8) {
            Group {
                if activity.working || activity.count > 0 {
                    if reduceMotion || !motion {
                        Image(systemName: "circle.dotted").font(.system(size: 15, weight: .semibold))
                    } else {
                        ProgressView().controlSize(.small).tint(theme.settled)
                    }
                } else {
                    Image(systemName: "arrow.up").font(.system(size: 12, weight: .semibold))
                }
            }
            .foregroundStyle(activity.working || activity.count > 0 ? theme.settled : theme.mutedForeground)
            .frame(width: 20).accessibilityHidden(true)
            Text(activity.title)
                .font(.tot(.footnote, weight: .semibold))
                .lineLimit(1)
                .layoutPriority(1)
            Spacer(minLength: 2)
            if let detail = activity.detail {
                Text(detail).font(.tot(.caption)).foregroundStyle(theme.mutedForeground).lineLimit(1)
            }
            if activity.count > 0 {
                Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(theme.mutedForeground).accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: cardHeight)
        .contentShape(.rect)
        .glassEffect(activity.count > 0 ? .regular.interactive() : .regular, in: .rect(cornerRadius: 15))
        .accessibilityElement(children: .combine)
    }
}

/// Web `StateMark`: one icon and tone per task state.
struct TaskStateMark: View {
    @Environment(\.conversationTheme) private var theme
    let state: String

    private func tone(_ state: String) -> Color {
        switch state {
        case "needs-input", "blocked", "budget-wait": theme.waiting
        case "failed": theme.destructive
        case "ready-to-test", "done", "shipped": theme.settled
        case "working", "checking": .primary
        default: theme.mutedForeground
        }
    }

    var body: some View {
        Group {
            switch state {
            case "working", "checking": ProgressView().controlSize(.mini)
            case "needs-input": Image(systemName: "questionmark.bubble")
            case "blocked", "budget-wait": Image(systemName: "exclamationmark.circle")
            case "failed": Image(systemName: "xmark.circle")
            case "ready-to-test", "done": Image(systemName: "checkmark.circle")
            case "shipped": Image(systemName: "shippingbox")
            case "held": Image(systemName: "pause.circle")
            default: Image(systemName: "circle.dashed")
            }
        }
        .font(.tot(.caption)).foregroundStyle(tone(state)).tint(tone(state))
        .accessibilityHidden(true)
    }
}
