import SwiftUI

struct AgentsBar: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var openProject: ((ProjectActivity) -> Void)? = nil
    private enum Selection: Identifiable {
        case coordinator, project(ProjectActivity), persona(PersonaActivity), child(ConversationWindow.Child)

        var id: String {
            switch self {
            case .coordinator: "coordinator"
            case .project(let group): "project:\(group.id)"
            case .persona(let persona): "persona:\(persona.id)"
            case .child(let child): "child:\(child.id)"
            }
        }
    }
    @State private var selected: Selection?

    var body: some View {
        let groups = store.projectActivity
        let personas = store.personaActivity
        let children = store.delegatedChildren
        let coordinator = store.coordinatorActivityLabel != nil
        let working = coordinator || !groups.isEmpty || !personas.isEmpty || !children.isEmpty
        DockSlot(present: working,
                 insertion: reduceMotion ? .identity : .activityPillEntrance(anchor: .leading),
                 removal: reduceMotion ? .identity : .activityPillExit(anchor: .leading)) {
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    if coordinator {
                        card(.coordinator, label: "\(store.nickname) is working", id: "tot.coordinator-working") {
                            CompanionView(working: true).frame(width: 16, height: 16)
                        }
                    }
                    ForEach(groups) { group in
                        let label = group.active && store.phase == "Connected" && !group.needsAnswer && !group.needsApproval
                            ? group.project.map { "\($0) is working" } ?? "Project work"
                            : group.label(connected: store.phase == "Connected")
                        card(.project(group), label: label, id: "tot.project-activity.\(group.id)",
                             hint: "Shows this project's bot and workers") {
                            ProjectIconView(projectId: group.projectId, size: 16, name: group.project)
                        }
                    }
                    ForEach(personas) { persona in
                        let profile = store.personaProfiles[persona.id]
                        card(.persona(persona), label: "\(persona.name) is working", id: "tot.persona-activity.\(persona.id)") {
                            PersonaTile(id: persona.id, icon: profile?.icon, color: profile?.color ?? .slate,
                                        updatedAt: profile?.updatedAt ?? "", size: 16)
                        }
                    }
                    ForEach(children) { child in
                        card(.child(child), label: child.title, id: "tot.child-activity.\(child.id)") {
                            Image(systemName: "bubble.left").accessibilityHidden(true)
                        }
                    }
                }.padding(.horizontal, 4)
            }
            .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .accessibilityIdentifier("tot.task-cards")
        }
        .animation(reduceMotion ? nil : .smooth(duration: DockContraction.duration), value: working)
        .sheet(item: $selected) { selection in
            NavigationStack {
                switch selection {
                case .project(let group):
                    ProjectActivityView(group: group)
                case .persona(let persona):
                    if let environment = store.personaEnvironment {
                        List { PersonaActivityRows(persona: persona, environment: environment) }
                            .phoneListSurface().navigationTitle(persona.name).inlineNavigationTitle()
                            .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { selected = nil } } }
                    }
                case .coordinator, .child:
                    List {
                        if case .child(let child) = selection {
                            LabeledContent(child.title, value: children.first { $0.id == child.id }?.status.capitalized ?? "No active work")
                        } else {
                            Text(coordinator ? "Working" : "No active work")
                        }
                    }.phoneListSurface().navigationTitle("Current work").inlineNavigationTitle()
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { selected = nil } } }
                }
            }.sheetSizing().presentationBackground(theme.background)
        }
    }

    private func card(_ selection: Selection, label: String, id: String, hint: String = "Shows work details",
                      @ViewBuilder icon: () -> some View) -> some View {
        Button {
            if case .project(let group) = selection, let openProject { openProject(group) }
            else { selected = selection }
        } label: {
            HStack(spacing: 8) { icon(); Text(label).font(.tot(.footnote)) }
                .padding(.horizontal, 12).frame(minHeight: 36)
                .glassEffect(.regular.interactive(), in: .capsule)
                .frame(minHeight: 44).contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityHint(hint)
        .accessibilityIdentifier(id)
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
