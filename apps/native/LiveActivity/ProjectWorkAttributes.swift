import ActivityKit
import Foundation

/// One Live Activity per Tot project. Compiled into both the app and the widget extension.
///
/// Fixed attributes are set once when the activity starts and never change, so the project
/// icon lives here: remote content updates only carry `ContentState` and cannot drop it.
/// ActivityKit limits attributes plus state to 4 KB, so `icon` must be a tiny PNG.
struct ProjectWorkAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var title: String
        /// Wire value: working, question, approval, paused or finished. Kept as a string so an
        /// unknown value from a newer host still decodes; read it through `phase`.
        var status: String
        var count: Int
        /// Unix seconds.
        var startedAt: Double

        var phase: ProjectWorkPhase { ProjectWorkPhase(rawValue: status) ?? .unknown }
        var startDate: Date { Date(timeIntervalSince1970: startedAt) }
    }

    let instanceId: String
    let projectKey: String
    let projectName: String
    /// Locally resolved PNG, at most about 64×64 px. `nil` shows the folder symbol.
    let icon: Data?

    /// Opened when the person taps the activity. The app should route it to the project.
    var openURL: URL {
        var components = URLComponents()
        components.scheme = "tot"
        components.host = "project"
        components.queryItems = [
            URLQueryItem(name: "instance", value: instanceId),
            URLQueryItem(name: "project", value: projectKey),
        ]
        return components.url ?? URL(string: "tot://")!
    }
}

enum ProjectWorkPhase: String, CaseIterable, Sendable {
    case working, question, approval, paused, finished, unknown

    /// The person must act before work continues.
    var needsPerson: Bool { self == .question || self == .approval }
    var isLive: Bool { self == .working }
}
