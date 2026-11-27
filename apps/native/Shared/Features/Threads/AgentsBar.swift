import SwiftUI

struct AgentsBar: View {
    @Environment(\.conversationTheme) private var theme
    @Environment(TotStore.self) private var store
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selected: ProjectActivity?
    @State private var selectedPersona: PersonaActivity?
    @State private var action: Agent?
    private let pillHeight: CGFloat = 36

    var body: some View {
        let groups = store.projectActivity
        let personas = store.personaActivity
        let cards = (store.coordinatorActivityLabel == nil ? [] : ["tot"])
            + personas.map { "persona:\($0.id)" } + groups.map { "project:\($0.id)" }
        let entrance: AnyTransition = reduceMotion ? .identity : .activityPillEntrance(anchor: .leading)
        let exit: AnyTransition = reduceMotion ? .identity : .activityPillExit()
        let barExit: AnyTransition = reduceMotion ? .identity : .activityPillExit(anchor: .leading)
        let transition = AnyTransition.asymmetric(insertion: entrance, removal: exit)
        DockSlot(present: !cards.isEmpty, insertion: entrance, removal: barExit) {
            GlassEffectContainer(spacing: 8) {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        if let label = store.coordinatorActivityLabel {
                            HStack(spacing: 8) {
                                CompanionView(working: true).frame(width: 16, height: 16)
                                Text(label).font(.tot(.footnote)).lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                                    .frame(maxWidth: dynamicTypeSize.isAccessibilitySize ? 220 : nil)
                            }
                            .padding(.horizontal, 12).frame(minHeight: pillHeight)
                            .glassEffect(.regular, in: .capsule)
                            .accessibilityElement(children: .combine)
                            .accessibilityValue("Working")
                            .accessibilityIdentifier("tot.coordinator-working")
                            .transition(transition)
                        }
                        ForEach(personas) { persona in
                            personaCard(persona)
                                .transition(transition)
                        }
                        ForEach(groups) { group in
                            let label = group.label(connected: store.phase == "Connected", coordinatorName: store.nickname)
                            HStack(spacing: 0) {
                                Button { selected = group } label: {
                                    HStack(spacing: 8) {
                                        ProjectIconView(projectId: group.projectId)
                                        Text(label)
                                            .font(.tot(.footnote, weight: .medium)).lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                                            .frame(maxWidth: dynamicTypeSize.isAccessibilitySize ? 200 : nil)
                                        if group.agents.count > 1 {
                                            Text("\(group.agents.count)").font(.tot(.caption)).monospacedDigit().foregroundStyle(.secondary)
                                        }
                                        if group.needsAnswer || group.needsApproval {
                                            Image(systemName: "questionmark.circle.fill").foregroundStyle(theme.waiting)
                                        }
                                    }
                                    .padding(.horizontal, 12).frame(minHeight: pillHeight).contentShape(.capsule)
                                }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("tot.project-activity.\(group.id)")
                                .accessibilityLabel(label + (group.agents.count > 1 ? ", \(group.agents.count) threads" : ""))
                                .accessibilityHint("Shows project threads and work controls")
                                if group.agents.count == 1, let agent = group.agents.first {
                                    Divider().frame(height: 16)
                                    Button(agent.resumable == true ? "Resume project work" : "Pause project work",
                                           systemImage: agent.resumable == true ? "play" : "pause") { action = agent }
                                        .labelStyle(.iconOnly).font(.tot(.footnote)).frame(width: pillHeight, height: pillHeight).contentShape(.rect)
                                        .disabled(!store.canControl(agent))
                                }
                            }
                            .foregroundStyle(theme.foreground)
                            .glassEffect(.regular.interactive(), in: .capsule)
                            .transition(transition)
                        }
                    }.padding(.horizontal, 4).padding(.vertical, 2)
                }
                .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                .accessibilityIdentifier("tot.task-cards")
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
        .animation(reduceMotion ? nil : .smooth(duration: DockContraction.duration), value: cards)
        .sheet(item: $selected) { group in
            NavigationStack { ProjectActivityView(group: group) }
                .sheetSizing()
                .presentationBackground(theme.background)
        }
        // Active project threads open from these pills; keep their recent history ready.
        .task(id: groups.flatMap { $0.agents.map(\.id) }) {
            guard let api = store.api, let instance = store.connection?.instanceId else { return }
            for agent in groups.flatMap(\.agents).prefix(3) { WorkerThreadCache.warm(agent.reference, instance: instance, api: api) }
        }
        .sheet(item: $selectedPersona) { persona in
            if let environment = store.personaEnvironment {
                NavigationStack { PersonaActivityView(persona: persona, environment: environment) }
                    .sheetSizing()
                    .presentationBackground(theme.background)
            }
        }
    }

    private func personaCard(_ persona: PersonaActivity) -> some View {
        let profile = store.personaProfiles[persona.id]
        let label = persona.needsInput ? "\(persona.name) needs you" : "\(persona.name) is working"
        return Button { selectedPersona = persona } label: {
            HStack(spacing: 8) {
                PersonaTile(id: persona.id, icon: profile?.icon, color: profile?.color ?? .slate,
                            updatedAt: profile?.updatedAt ?? "", size: 16)
                Text(label).font(.tot(.footnote, weight: .medium))
                    .foregroundStyle(persona.needsInput ? theme.waiting : theme.foreground)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                    .frame(maxWidth: dynamicTypeSize.isAccessibilitySize ? 220 : 200)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: pillHeight)
            .glassEffect(.regular.interactive(), in: .capsule)
            .frame(minHeight: 44)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .disabled(store.personaEnvironment == nil)
        .accessibilityIdentifier("tot.persona-activity.\(persona.id)")
        .accessibilityLabel(label)
        .accessibilityHint("Shows persona conversations and workers")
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
