import SwiftUI

struct ComposerActivity {
    enum Reply: String {
        case working = "Working"
        case queued = "Queued"
    }
    var reply: Reply? = nil
    var workers: [WorkerReference] = []
    var children: [ConversationWindow.Child] = []

    var count: Int { workers.count + children.count }
    var visible: Bool { reply != nil || count > 0 }
    var spinning: Bool { reply == .working || count > 0 }
    var workerCount: String { "\(count) \(count == 1 ? "worker" : "workers")" }
    var title: String { count > 0 ? "\(workerCount) in progress" : reply?.rawValue ?? "" }
    var detail: String? { count > 0 ? reply?.rawValue : nil }
    var accessibilityTitle: String { detail.map { "\(title), \($0)" } ?? title }
}

struct AgentsBar: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(PhoneAppearance.motion) private var motion = true
    var channel: TotStore.PhoneChannel? = nil
    var threadId: String? = nil
    var openActivity: (() -> Void)? = nil
    @ScaledMetric(relativeTo: .footnote) private var touchHeight: CGFloat = 44
    @State private var showDetails = false

    var body: some View {
        let activity = store.composerActivity(channel: channel, threadId: threadId)
        DockSlot(present: activity.visible,
                 insertion: reduceMotion ? .identity : .opacity,
                 removal: reduceMotion ? .identity : .opacity) {
            Group {
                if activity.count > 0 {
                    Button {
                        if let openActivity { openActivity() } else { showDetails = true }
                    } label: { content(activity) }
                        .buttonStyle(.plain)
                        .accessibilityLabel(activity.accessibilityTitle)
                        .accessibilityHint(channel == nil ? "Opens In flight" :
                                           channel?.projectId != nil ? "Opens Project team" : "Shows this chat’s workers")
                } else {
                    content(activity)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(activity.title)
                }
            }
            .accessibilityIdentifier("tot.composer-activity")
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .sheet(isPresented: $showDetails) {
            NavigationStack {
                ActivityDrawerContent {
                    if activity.workers.isEmpty {
                        ContentUnavailableView("No work in flight", systemImage: "circle.dotted")
                    } else {
                        ActivityDrawerCard {
                            ForEach(activity.workers) { worker in
                                NavigationLink(value: worker) {
                                    ActivityDrawerRow { ProjectWorkerRow(worker) }
                                }.buttonStyle(.plain)
                            }
                        }
                    }
                }
                .navigationTitle("In flight").inlineNavigationTitle()
                .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { showDetails = false } } }
            }
            .sheetSizing()
        }
    }

    private func content(_ activity: ComposerActivity) -> some View {
        let animate = activity.spinning && motion && !reduceMotion
        return HStack(spacing: 7) {
            Group {
                if animate {
                    ProgressView().controlSize(.mini).tint(theme.settled)
                } else if activity.spinning {
                    TotIcon.inFlight.image(13).foregroundStyle(theme.settled)
                } else {
                    Image(systemName: "clock").foregroundStyle(theme.settled)
                }
            }
            .frame(width: 16, height: 16)
            .accessibilityHidden(true)
            ActivityShimmer(title: activity.title, animate: animate)
                .layoutPriority(1)
            if let detail = activity.detail {
                Text(detail).font(.tot(.caption)).foregroundStyle(theme.mutedForeground).lineLimit(2)
            }
            if activity.count > 0 {
                Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(theme.mutedForeground).accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(theme.card, in: Capsule())
        .overlay { Capsule().strokeBorder(theme.border).allowsHitTesting(false) }
        .frame(minWidth: 44, minHeight: max(44, touchHeight), alignment: .leading)
        .contentShape(Rectangle())
    }
}

private struct ActivityShimmer: View {
    @Environment(\.conversationTheme) private var theme
    let title: String
    let animate: Bool

    private var label: some View {
        Text(title).font(.tot(.footnote, weight: .semibold))
            .lineLimit(2).fixedSize(horizontal: false, vertical: true)
    }

    var body: some View {
        if animate {
            TimelineView(.animation(minimumInterval: 1.0 / 24)) { frame in
                let x = frame.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2.6) / 2.6 * 1.8 - 0.4
                let base = theme.foreground.opacity(0.82)
                label.foregroundStyle(LinearGradient(colors: [base, theme.foreground, base],
                    startPoint: UnitPoint(x: x - 0.22, y: 0.5), endPoint: UnitPoint(x: x + 0.22, y: 0.5)))
            }
        } else {
            label.foregroundStyle(theme.foreground)
        }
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
