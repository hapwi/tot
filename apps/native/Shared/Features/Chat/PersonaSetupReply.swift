import SwiftUI

struct PersonaSetupReply<Content: View>: View {
    @Environment(TotStore.self) private var store
    @Environment(\.conversationTheme) private var theme
    let setup: PersonaSetup
    let message: ChatMessage
    let openQuestion: ((String) -> Void)?
    @ViewBuilder let content: () -> Content

    var body: some View {
        let profile = setup.id.flatMap { store.personaProfiles[$0] }
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 10) {
                if let profile {
                    PersonaTile(id: profile.id, icon: profile.icon, color: profile.color,
                                updatedAt: profile.updatedAt, size: 32)
                } else {
                    Image(systemName: "theatermasks").foregroundStyle(.secondary)
                        .frame(width: 32, height: 32)
                        .background(theme.border, in: .rect(cornerRadius: 8))
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(setup.name ?? "Persona setup").font(.tot(.headline)).accessibilityAddTraits(.isHeader)
                    if let id = setup.id { Text("/\(id)").font(.tot(.caption)).foregroundStyle(.secondary) }
                    Label(status, systemImage: symbol).font(.tot(.caption, weight: .medium))
                        .foregroundStyle(setup.phase == .failed ? theme.destructive :
                            setup.phase == .saved ? theme.settled : theme.mutedForeground)
                }
            }
            content()
            if setup.phase == .input || setup.phase == .review {
                if let request = setup.requestId, let openQuestion,
                   let docked = store.dockedRequests(for: nil).first(where: { $0.request.key == request }) {
                    action("Answer") { openQuestion(docked.request.key) }
                } else if setup.requestId == nil, store.canReply(to: message) {
                    action("Reply") { store.reply(to: message) }
                }
            }
            if setup.phase == .saved, let id = profile?.id, store.connection?.canChat == true {
                action("Use persona") { store.usePersona(id) }
                    .disabled(store.draft.reply != nil || store.draft.pending != nil || store.customizeRequest != nil)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(theme.card, in: .rect(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.border).allowsHitTesting(false) }
        .accessibilityIdentifier("tot.persona-setup")
    }

    private func action(_ title: String, _ perform: @escaping () -> Void) -> some View {
        Button(title, action: perform).font(.tot(.subheadline, weight: .medium)).frame(minHeight: 44)
    }

    private var status: String {
        switch setup.phase {
        case .creating: setup.updating == true ? "Updating" : "Setting up"
        case .input: "Needs your input"
        case .review: "Ready to review"
        case .draft: "Draft"
        case .saved: "Saved"
        case .failed: "Could not save"
        }
    }

    private var symbol: String {
        switch setup.phase {
        case .creating: "ellipsis.circle"
        case .input, .review: "bubble.left"
        case .draft: "doc"
        case .saved: "checkmark.circle"
        case .failed: "exclamationmark.triangle"
        }
    }
}
