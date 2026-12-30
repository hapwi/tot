import ActivityKit
import SwiftUI
import UIKit
import WidgetKit

@main
struct TotLiveActivityBundle: WidgetBundle {
    var body: some Widget {
        ProjectWorkWidget()
        WorkLauncherWidget()
    }
}

struct ProjectWorkWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ProjectWorkAttributes.self) { context in
            ProjectWorkLockScreen(context: context)
                .widgetURL(context.attributes.openURL)
                .activitySystemActionForegroundColor(.primary)
        } dynamicIsland: { context in
            let state = context.state
            let phase = state.phase
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    ProjectIcon(attributes: context.attributes, size: 44)
                        .padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    ProjectWorkTrailing(state: state, stale: context.isStale)
                        .padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(context.attributes.projectName)
                            .font(.headline)
                            .lineLimit(1)
                        StatusLabel(phase: phase, status: state.status, stale: context.isStale)
                            .font(.subheadline)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    ProjectWorkDetail(state: state, stale: context.isStale)
                        .padding(.horizontal, 4)
                        .padding(.top, 4)
                }
            } compactLeading: {
                ProjectIcon(attributes: context.attributes, size: 22)
                    .accessibilityLabel(context.attributes.projectName)
            } compactTrailing: {
                CompactTrailing(state: state, stale: context.isStale)
            } minimal: {
                MinimalView(attributes: context.attributes, phase: phase, stale: context.isStale)
            }
            .widgetURL(context.attributes.openURL)
            .keylineTint(phase.tint)
        }
        .supplementalActivityFamilies([.small])
    }
}

// MARK: - Lock Screen and supplemental families

private struct ProjectWorkLockScreen: View {
    let context: ActivityViewContext<ProjectWorkAttributes>
    @Environment(\.activityFamily) private var family

    var body: some View {
        switch family {
        case .small: small
        default: medium
        }
    }

    /// Lock Screen, StandBy and banner.
    private var medium: some View {
        let state = context.state
        return HStack(alignment: .top, spacing: 12) {
            ProjectIcon(attributes: context.attributes, size: 40)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(context.attributes.projectName)
                        .font(.headline)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    StatusPill(phase: state.phase, status: state.status, stale: context.isStale)
                }
                ProjectWorkDetail(state: state, stale: context.isStale)
            }
        }
        .padding(16)
        .opacity(context.isStale ? 0.7 : 1)
        .accessibilityElement(children: .combine)
    }

    /// Apple Watch Smart Stack and CarPlay.
    private var small: some View {
        let state = context.state
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                ProjectIcon(attributes: context.attributes, size: 20)
                Text(context.attributes.projectName)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
            }
            StatusLabel(phase: state.phase, status: state.status, stale: context.isStale)
                .font(.caption2)
            Text(state.title)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .accessibilityElement(children: .combine)
    }
}

/// Task title plus the meta line shared by the Lock Screen and the expanded island.
private struct ProjectWorkDetail: View {
    let state: ProjectWorkAttributes.ContentState
    let stale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(state.title)
                .font(.subheadline)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 6) {
                if let prompt = state.phase.prompt, !stale {
                    Text(prompt)
                        .foregroundStyle(state.phase.tint)
                } else if state.phase.isLive, !stale {
                    Image(systemName: "clock")
                        .accessibilityHidden(true)
                    ElapsedText(start: state.startDate)
                }
                if state.count > 1 {
                    Text("\(state.count) tasks")
                }
                if stale {
                    Label("Not up to date", systemImage: "exclamationmark.arrow.circlepath")
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
    }
}

// MARK: - Dynamic Island pieces

private struct ProjectWorkTrailing: View {
    let state: ProjectWorkAttributes.ContentState
    let stale: Bool

    var body: some View {
        if state.phase.isLive, !stale {
            ElapsedText(start: state.startDate)
                .font(.headline)
                .foregroundStyle(state.phase.tint)
                .frame(maxWidth: 64, alignment: .trailing)
        } else {
            PhaseSymbol(phase: state.phase, stale: stale)
                .font(.title2)
        }
    }
}

private struct CompactTrailing: View {
    let state: ProjectWorkAttributes.ContentState
    let stale: Bool

    var body: some View {
        if state.phase.isLive, !stale {
            ElapsedText(start: state.startDate)
                .foregroundStyle(state.phase.tint)
                .frame(maxWidth: 44)
        } else {
            PhaseSymbol(phase: state.phase, stale: stale)
        }
    }
}

/// Shown when another activity shares the island. The icon carries identity; a badge carries
/// anything the person must act on.
private struct MinimalView: View {
    let attributes: ProjectWorkAttributes
    let phase: ProjectWorkPhase
    let stale: Bool

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            ProjectIcon(attributes: attributes, size: 22)
            if phase.needsPerson || phase == .finished || stale {
                Circle()
                    .fill(stale ? Color.gray : phase.tint)
                    .frame(width: 8, height: 8)
                    .overlay(Circle().stroke(.black, lineWidth: 1.5))
                    .offset(x: 2, y: 2)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(attributes.projectName), \(stale ? "not up to date" : phase.label(raw: ""))")
    }
}

// MARK: - Shared components

private struct ElapsedText: View {
    let start: Date

    var body: some View {
        // Clamp so host clock skew never shows a countdown.
        Text(timerInterval: min(start, .now)...Date.distantFuture, countsDown: false)
            .monospacedDigit()
            .multilineTextAlignment(.trailing)
    }
}

private struct PhaseSymbol: View {
    let phase: ProjectWorkPhase
    let stale: Bool

    var body: some View {
        Image(systemName: stale ? "exclamationmark.arrow.circlepath" : phase.symbol)
            .symbolRenderingMode(.hierarchical)
            .foregroundStyle(stale ? Color.secondary : phase.tint)
            .accessibilityLabel(stale ? "Not up to date" : phase.label(raw: ""))
    }
}

private struct StatusLabel: View {
    let phase: ProjectWorkPhase
    let status: String
    let stale: Bool

    var body: some View {
        Label {
            Text(phase.label(raw: status))
        } icon: {
            Image(systemName: phase.symbol)
                .foregroundStyle(stale ? Color.secondary : phase.tint)
        }
        .foregroundStyle(stale ? Color.secondary : phase.tint)
        .lineLimit(1)
    }
}

private struct StatusPill: View {
    let phase: ProjectWorkPhase
    let status: String
    let stale: Bool

    var body: some View {
        let tint = stale ? Color.secondary : phase.tint
        HStack(spacing: 4) {
            Image(systemName: phase.symbol)
                .accessibilityHidden(true)
            Text(phase.label(raw: status))
        }
        .font(.caption.weight(.semibold))
        .lineLimit(1)
        .foregroundStyle(tint)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(tint.opacity(0.16), in: Capsule())
        .fixedSize()
    }
}

/// Use the same project mark and folder fallback as Tot’s activity dock.
private struct ProjectIcon: View {
    let attributes: ProjectWorkAttributes
    let size: CGFloat

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.24, style: .continuous)
        Group {
            if let data = attributes.icon, let image = UIImage(data: data) {
                Image(uiImage: image)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
            } else {
                Image(systemName: "folder")
                    .font(.system(size: size * 0.58, weight: .medium))
                    .frame(width: size, height: size)
                    .background(.quaternary, in: shape)
            }
        }
        .frame(width: size, height: size)
        .clipShape(shape)
        .overlay(shape.strokeBorder(.white.opacity(0.12), lineWidth: 0.5))
        .accessibilityHidden(true)
    }


}

// MARK: - Phase presentation

private extension ProjectWorkPhase {
    var tint: Color {
        switch self {
        case .working: .blue
        case .question: .purple
        case .approval: .orange
        case .paused: .gray
        case .finished: .green
        case .unknown: .secondary
        }
    }

    var symbol: String {
        switch self {
        case .working: "hammer.fill"
        case .question: "questionmark.bubble.fill"
        case .approval: "hand.raised.fill"
        case .paused: "pause.circle.fill"
        case .finished: "checkmark.circle.fill"
        case .unknown: "circle.fill"
        }
    }

    /// `raw` is shown for a status this build does not know yet.
    func label(raw: String) -> String {
        switch self {
        case .working: "Working"
        case .question: "Question"
        case .approval: "Needs approval"
        case .paused: "Paused"
        case .finished: "Finished"
        case .unknown: raw.isEmpty ? "Updated" : raw.capitalized
        }
    }

    var prompt: String? {
        switch self {
        case .question: "Tap to answer in Tot"
        case .approval: "Tap to review in Tot"
        default: nil
        }
    }
}

// MARK: - Previews

#Preview("Lock Screen", as: .content, using: ProjectWorkAttributes(
    instanceId: "preview", projectKey: "tot", projectName: "Tot iOS", icon: nil
)) {
    ProjectWorkWidget()
} contentStates: {
    ProjectWorkAttributes.ContentState(title: "Wire Live Activity updates into the host", status: "working",
                                       count: 3, startedAt: Date.now.addingTimeInterval(-754).timeIntervalSince1970)
    ProjectWorkAttributes.ContentState(title: "Which bundle ID should the widget use?", status: "question",
                                       count: 1, startedAt: Date.now.timeIntervalSince1970)
    ProjectWorkAttributes.ContentState(title: "Run database migration", status: "approval",
                                       count: 2, startedAt: Date.now.timeIntervalSince1970)
    ProjectWorkAttributes.ContentState(title: "Shipped the release notes", status: "finished",
                                       count: 1, startedAt: Date.now.timeIntervalSince1970)
}

#Preview("Island expanded", as: .dynamicIsland(.expanded), using: ProjectWorkAttributes(
    instanceId: "preview", projectKey: "tot", projectName: "Tot iOS", icon: nil
)) {
    ProjectWorkWidget()
} contentStates: {
    ProjectWorkAttributes.ContentState(title: "Wire Live Activity updates into the host", status: "working",
                                       count: 3, startedAt: Date.now.addingTimeInterval(-754).timeIntervalSince1970)
    ProjectWorkAttributes.ContentState(title: "Which bundle ID should the widget use?", status: "question",
                                       count: 1, startedAt: Date.now.timeIntervalSince1970)
}

#Preview("Island compact", as: .dynamicIsland(.compact), using: ProjectWorkAttributes(
    instanceId: "preview", projectKey: "tot", projectName: "Tot iOS", icon: nil
)) {
    ProjectWorkWidget()
} contentStates: {
    ProjectWorkAttributes.ContentState(title: "Wire Live Activity updates", status: "working",
                                       count: 3, startedAt: Date.now.addingTimeInterval(-754).timeIntervalSince1970)
    ProjectWorkAttributes.ContentState(title: "Run database migration", status: "approval",
                                       count: 1, startedAt: Date.now.timeIntervalSince1970)
}

// Only navigation links live in this widget. The host session and its
// credentials remain in the app. Project progress stays in Live Activities.
private struct WorkLauncherEntry: TimelineEntry {
    let date: Date
}

private struct WorkLauncherProvider: TimelineProvider {
    func placeholder(in context: Context) -> WorkLauncherEntry { .init(date: .now) }
    func getSnapshot(in context: Context, completion: @escaping (WorkLauncherEntry) -> Void) {
        completion(.init(date: .now))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<WorkLauncherEntry>) -> Void) {
        completion(.init(entries: [.init(date: .now)], policy: .never))
    }
}

private struct WorkLauncherWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "Tot.Work", provider: WorkLauncherProvider()) { _ in
            WorkLauncherView().containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Developer controls")
        .description("Jump to your work, reviews, terminals or saved routines.")
        .supportedFamilies([.systemMedium, .accessoryCircular, .accessoryRectangular])
    }
}

private struct WorkLauncherView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .accessoryCircular:
            Image(systemName: "terminal").accessibilityLabel("Open terminals")
                .widgetURL(URL(string: "tot://work/terminals"))
        case .accessoryRectangular:
            Label("Work in flight", systemImage: "list.bullet.clipboard").font(.headline)
                .widgetURL(URL(string: "tot://work/active"))
        default:
            VStack(alignment: .leading, spacing: 10) {
                Link(destination: URL(string: "tot://work/chat")!) {
                    Label("Ask Tot", systemImage: "bubble.left").font(.headline)
                }
                HStack(spacing: 6) {
                    item("In flight", "list.bullet.clipboard", "active")
                    item("Reviews", "doc.text.magnifyingglass", "review")
                    item("Terminals", "terminal", "terminals")
                    item("Routines", "calendar.badge.clock", "routines")
                }
            }
        }
    }

    private func item(_ name: String, _ icon: String, _ route: String) -> some View {
        Link(destination: URL(string: "tot://work/" + route)!) {
            VStack(spacing: 6) {
                Image(systemName: icon).font(.title3)
                Text(name).font(.caption).lineLimit(1).minimumScaleFactor(0.75)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
        }
    }
}
