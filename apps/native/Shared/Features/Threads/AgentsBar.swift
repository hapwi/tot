import SwiftUI

struct ComposerActivity {
    enum Reply: String {
        case working = "Working"
        case starting = "Starting response"
        case queued = "Queued"
        case unconfirmed = "Delivery unconfirmed"
    }
    enum Work {
        case running(Int), snoozed(Int), inFlight, unavailable

        var title: String {
            switch self {
            case .running(1): "1 worker running"
            case .running(let count): "\(count) workers running"
            case .snoozed(1): "1 worker snoozed"
            case .snoozed(let count): "\(count) workers snoozed"
            case .inFlight: "Work in flight"
            case .unavailable: "Worker status unavailable"
            }
        }

        var running: Bool { if case .running = self { return true }; return false }
    }
    var reply: Reply? = nil
    var startup: String? = nil
    var waiting: Work? = nil
    var workers: [WorkerReference] = []
    var children: [ConversationWindow.Child] = []

    var count: Int { workers.count + children.count }
    var work: Work? { count > 0 ? .running(count) : waiting }
    var visible: Bool { reply != nil || work != nil }
}

struct AgentsBar: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @AppStorage(PhoneAppearance.motion) private var motion = true
    var channel: TotStore.PhoneChannel? = nil
    var threadId: String? = nil
    var openActivity: (() -> Void)? = nil
    @ScaledMetric(relativeTo: .footnote) private var cardHeight: CGFloat = 28

    var body: some View {
        let activity = store.composerActivity(channel: channel, threadId: threadId)
        DockSlot(present: activity.visible,
                 insertion: reduceMotion ? .identity : .opacity,
                 removal: reduceMotion ? .identity : .opacity) {
            GlassEffectContainer(spacing: 0) {
                HStack(spacing: 5) {
                    if let work = activity.work {
                        workCard(work)
                            .accessibilityIdentifier("tot.composer-activity")
                            .layoutPriority(dynamicTypeSize.isAccessibilitySize ? 0 : 1)
                    }
                    if let reply = activity.reply {
                        if let startup = activity.startup {
                            statusCard("\(startup)…", running: true)
                                .accessibilityIdentifier("tot.composer-activity.reply")
                        } else if reply == .working, channel == nil, threadId == nil {
                            // Main chat: the live step, or a playful word while it only thinks.
                            TimelineView(.periodic(from: .now, by: 1)) { context in
                                card(StatusWords.phrase(step: store.coordinatorStep.step,
                                                        since: store.coordinatorStep.since, now: context.date),
                                     running: true, worker: false)
                            }
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel("\(store.nickname) is working")
                            .accessibilityIdentifier("tot.composer-activity.reply")
                        } else {
                            statusCard(reply == .working ? "\(channel?.title ?? store.nickname) is working" : reply.rawValue,
                                       running: reply == .working)
                                .accessibilityIdentifier("tot.composer-activity.reply")
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private func workCard(_ work: ComposerActivity.Work) -> some View {
        if let openActivity {
            Button(action: openActivity) {
                card(work.title, running: work.running, worker: true,
                     chevron: channel == nil ? "chevron.up" : "chevron.forward")
            }
            .buttonStyle(.plain)
            .accessibilityLabel(work.title)
            .accessibilityHint(channel == nil ? "Opens In flight" : "Opens Project team")
        } else {
            statusCard(work.title, running: work.running, worker: true)
        }
    }

    private func statusCard(_ title: String, running: Bool, worker: Bool = false) -> some View {
        card(title, running: running, worker: worker)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(title)
    }

    private func card(_ title: String, running: Bool, worker: Bool, chevron: String? = nil) -> some View {
        let foreground = reduceTransparency ? theme.foreground : Color.primary
        let label = HStack(spacing: 6) {
            if running {
                Group {
                    if motion && !reduceMotion { ProgressView().controlSize(.mini).tint(foreground) }
                    else { TotIcon.inFlight.image(13) }
                }
                .frame(width: 15, height: 15)
                .accessibilityHidden(true)
            }
            Text(title).font(.tot(.caption)).lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                .foregroundStyle(worker && reduceTransparency ? theme.mutedForeground : foreground)
            if let chevron {
                Image(systemName: chevron).font(.system(size: 10, weight: .semibold))
                    .accessibilityHidden(true)
            }
        }
        .foregroundStyle(foreground)
        .padding(.horizontal, 9)
        .frame(minHeight: cardHeight)

        return Group {
            if reduceTransparency {
                label.background(theme.activityWell, in: .capsule)
                    .overlay { Capsule().strokeBorder(theme.activityBorder).allowsHitTesting(false) }
            } else {
                label.glassEffect(.regular.interactive(chevron != nil && !reduceMotion), in: .capsule)
            }
        }
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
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

/// The words above the composer while Tot works: its current step, or, while it only thinks,
/// a playful word that moves on every few seconds. Matches the desktop list.
enum StatusWords {
    static let words = [
        "Percolating…", "Noodling…", "Mulling it over…", "Pondering…", "Tinkering…", "Simmering…",
        "Brewing…", "Ruminating…", "Puzzling…", "Cogitating…", "Untangling…", "Connecting dots…",
        "Sketching…", "Whittling…", "Marinating…", "Ideating…", "Concocting…", "Rummaging…",
        "Wrangling…", "Calibrating…", "Synthesizing…", "Daydreaming productively…", "Spelunking…",
        "Finessing…", "Orchestrating…", "Hatching a plan…", "Herding thoughts…", "Shuffling notes…",
    ]
    static let seconds = 6.0

    static func phrase(step: String?, since: Date?, now: Date) -> String {
        if let step, !step.isEmpty, step != "Working on it…", step != "Thinking…" {
            return elapsed(step, since: since, now: now)
        }
        let started = since?.timeIntervalSince1970 ?? 0
        let seed = Int(abs(started) / 7)
        let tick = Int(max(0, now.timeIntervalSince1970 - started) / seconds)
        return elapsed(words[(seed + tick * 7) % words.count], since: since, now: now)
    }

    private static func elapsed(_ text: String, since: Date?, now: Date) -> String {
        guard let since else { return text }
        let secs = max(0, Int(now.timeIntervalSince(since)))
        let time = secs < 60 ? "\(secs)s" : secs < 3600 ? "\(secs / 60)m \(String(format: "%02d", secs % 60))s"
            : "\(secs / 3600)h \(String(format: "%02d", secs % 3600 / 60))m"
        return "\(text)  \(time)"
    }
}
