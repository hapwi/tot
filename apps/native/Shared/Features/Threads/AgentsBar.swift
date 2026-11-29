import SwiftUI

struct AgentsBar: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded = false
    @State private var action: Agent?

    var body: some View {
        let groups = store.projectActivity
        let personas = store.personaActivity
        let working = store.coordinatorActivityLabel != nil || !groups.isEmpty || !personas.isEmpty
        DockSlot(present: working,
                 insertion: reduceMotion ? .identity : .activityPillEntrance(anchor: .leading),
                 removal: reduceMotion ? .identity : .activityPillExit(anchor: .leading)) {
            ScrollView(.horizontal) {
                Button { expanded = true } label: {
                    HStack(spacing: 8) {
                        if store.coordinatorActivityLabel != nil {
                            CompanionView(working: true).frame(width: 16, height: 16)
                            Text("\(store.nickname) is working")
                        } else if groups.count == 1, personas.isEmpty, let group = groups.first, let project = group.project {
                            ProjectIconView(projectId: group.projectId, size: 16)
                            let name = project.caseInsensitiveCompare(store.nickname) == .orderedSame ? "\(project) project" : project
                            Text("\(name) is working")
                        } else if groups.isEmpty, personas.count == 1, let persona = personas.first {
                            let profile = store.personaProfiles[persona.id]
                            PersonaTile(id: persona.id, icon: profile?.icon, color: profile?.color ?? .slate,
                                        updatedAt: profile?.updatedAt ?? "", size: 16)
                            Text("\(persona.name) is working")
                        } else {
                            Image(systemName: "square.stack").accessibilityHidden(true)
                            Text(personas.isEmpty && !groups.isEmpty && groups.allSatisfy { $0.projectId != nil }
                                 ? "Project activity" : "Current activity")
                        }
                    }
                    .font(.tot(.footnote))
                    .padding(.horizontal, 12).frame(minHeight: 36)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .frame(minHeight: 44).contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Shows current work, project bots and workers")
                .accessibilityIdentifier("tot.coordinator-working")
                .padding(.horizontal, 4)
            }
            .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .accessibilityIdentifier("tot.task-cards")
        }
        .animation(reduceMotion ? nil : .smooth(duration: DockContraction.duration), value: working)
        .sheet(isPresented: $expanded) {
            NavigationStack {
                List {
                    if let coordinator = store.coordinatorActivityLabel {
                        Section(coordinator) {
                            if store.delegatedChildren.isEmpty { Text("Working") }
                            ForEach(store.delegatedChildren) { child in
                                LabeledContent(child.title, value: child.status.capitalized)
                            }
                        }
                    }
                    ForEach(groups) { group in
                        Section { Text(group.project ?? "Project work").font(.headline) }
                        ProjectActivityRows(group: group, action: $action)
                    }
                    if let environment = store.personaEnvironment {
                        ForEach(personas) { persona in
                            PersonaActivityRows(persona: persona, environment: environment)
                        }
                    }
                    if !working { Text("No active work").foregroundStyle(.secondary) }
                }
                .phoneListSurface()
                .navigationTitle("Current work").inlineNavigationTitle()
                .navigationDestination(for: WorkerReference.self) { WorkerThreadView(worker: $0) }
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { expanded = false } } }
                .workerActionDialog(action: $action)
            }.sheetSizing().presentationBackground(theme.background)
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
