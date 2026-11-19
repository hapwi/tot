import SwiftUI

struct AgentsBar: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var selected: ProjectActivity?
    @State private var action: Agent?
    var maxListHeight: CGFloat = 256

    var body: some View {
        let groups = store.projectActivity
        // The parent animates arrival and removal together with the transcript inset.
        let children = store.delegatedChildren
        DockSlot(present: !groups.isEmpty || store.coordinatorActivityLabel != nil || !children.isEmpty) {
            GlassEffectContainer(spacing: 8) {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        if let label = store.coordinatorActivityLabel {
                            HStack(spacing: 8) {
                                CompanionView(working: true).frame(width: 16, height: 16)
                                Text(label).font(.tot(.footnote)).lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                                    .frame(maxWidth: dynamicTypeSize.isAccessibilitySize ? 220 : nil)
                            }
                            .padding(.horizontal, 12).frame(minHeight: 36)
                            .glassEffect(.regular, in: .capsule)
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("tot.coordinator-working")
                        }
                        // Delegated work Tot started keeps its own pill until that child's run ends.
                        ForEach(children) { child in
                            HStack(spacing: 8) {
                                ProgressView().controlSize(.mini)
                                Text(child.title).font(.tot(.footnote)).lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                                    .frame(maxWidth: dynamicTypeSize.isAccessibilitySize ? 220 : 200)
                            }
                            .padding(.horizontal, 12).frame(minHeight: 36)
                            .glassEffect(.regular, in: .capsule)
                            .accessibilityElement(children: .combine)
                            .accessibilityLabel("\(child.title), still working")
                            .accessibilityIdentifier("tot.delegated.\(child.id)")
                        }
                        ForEach(groups) { group in
                            HStack(spacing: 0) {
                                Button { selected = group } label: {
                                    HStack(spacing: 8) {
                                        ProjectIconView(projectId: group.projectId)
                                        Text(group.label(connected: store.phase == "Connected"))
                                            .font(.tot(.footnote, weight: .medium)).lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                                            .frame(maxWidth: dynamicTypeSize.isAccessibilitySize ? 200 : nil)
                                        if group.agents.count > 1 {
                                            Text("\(group.agents.count)").font(.tot(.caption)).monospacedDigit().foregroundStyle(.secondary)
                                        }
                                        if group.needsAnswer {
                                            Image(systemName: "questionmark.circle.fill").foregroundStyle(theme.waiting)
                                        }
                                    }
                                    .padding(.horizontal, 12).frame(minHeight: 36).contentShape(.capsule)
                                }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("tot.project-activity.\(group.id)")
                                .accessibilityLabel(group.label(connected: store.phase == "Connected") + (group.agents.count > 1 ? ", \(group.agents.count) threads" : ""))
                                .accessibilityHint("Shows project threads and work controls")
                                if group.agents.count == 1, let agent = group.agents.first {
                                    Divider().frame(height: 16)
                                    Button(agent.resumable == true ? "Resume project work" : "Pause project work",
                                           systemImage: agent.resumable == true ? "play" : "pause") { action = agent }
                                        .labelStyle(.iconOnly).font(.tot(.footnote)).frame(width: 36, height: 36).contentShape(.rect)
                                        .disabled(!store.canControl(agent))
                                }
                            }
                            .foregroundStyle(theme.foreground)
                            .glassEffect(.regular.interactive(), in: .capsule)
                        }
                    }.padding(.horizontal, 4).padding(.vertical, 2)
                }
                .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                .accessibilityIdentifier("tot.task-cards")
            }
            .sheet(item: $selected) { group in
                NavigationStack { ProjectActivityView(group: group) }.sheetSizing(expandable: true)
            }
            .confirmationDialog(action?.resumable == true ? "Resume this project worker?" : "Pause this project worker?",
                                isPresented: Binding(get: { action != nil }, set: { if !$0 { action = nil } }), titleVisibility: .visible) {
                if let agent = action {
                    Button(agent.resumable == true ? "Resume" : "Pause") {
                        action = nil
                        Task { do { try await store.control(agent) } catch { store.error = error.localizedDescription } }
                    }
                }
                Button("Cancel", role: .cancel) { action = nil }
            } message: {
                Text("The worker keeps its existing thread and edits. Host permissions and pending approvals still apply.")
            }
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
