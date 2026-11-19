import Foundation

/// The places a connected user can go. The iPhone opens sheets and the Mac uses a sidebar.
enum TotSection: String, Identifiable, Hashable {
    case chat, tasks, decisions, workers, usage
    /// The iPhone opens this from its header. The Mac opens settings in its own window.
    case settings

    var id: String { rawValue }

    /// The sections shown in the Mac sidebar.
    static let sidebar: [TotSection] = [.chat, .tasks, .decisions, .workers]

    var title: String {
        switch self {
        case .chat: "Chat"
        case .tasks: "Tasks"
        case .decisions: "Decisions"
        case .workers: "Workers"
        case .usage: "Usage & limits"
        case .settings: "Settings"
        }
    }

    var symbol: String {
        switch self {
        case .chat: "bubble.left"
        case .tasks: "checklist"
        case .decisions: "questionmark.bubble"
        case .workers: "person.2"
        case .usage: "gauge.with.dots.needle.50percent"
        case .settings: "gearshape"
        }
    }
}
