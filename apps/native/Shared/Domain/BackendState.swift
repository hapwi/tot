import Foundation

/// The parts of Tot's `/api/state` projection this client renders. Optional views of the state
/// (tasks, decisions, coordinator) never prevent the conversation itself from loading.
struct BackendState: Decodable, Sendable {
    let selection: ComposerConfiguration.Selection?
    let discovery: ComposerConfiguration.Catalog?
    let rev: Int64?
    let instanceId: String
    let personasRevision: String?
    let providerStartup: [String: String]
    let messages: [ChatMessage]
    let history: History?
    let preferences: Preferences
    let work: [Work]
    let coordinator: Coordinator?
    let pendingInputs: [PendingRequest]
    let browserSignIns: [BrowserSignIn]
    struct BrowserSignIn: Decodable, Identifiable, Sendable {
        let id, origin, title, kind: String
        let username: Bool
    }
    let pullRequests: [TaskSummary.PullRequest]
    let releases: [Release]
    struct Release: Decodable, Identifiable, Sendable {
        let id, version, projectTitle, summary, commitUrl: String
        let repositoryUrl: String?
        let changes, checks: [String]?
    }
    let hapstack: Hapstack?
    let service: Service?
    let agents: Agents?
    /// Recent routine executions; older hosts omit them.
    let routineRuns: [ConversationRoutineRun]

    private enum Key: String, CodingKey {
        case pullRequests, releases, selection, discovery, rev, instanceId, personasRevision, providerStartup, messages, history, cursor, hasOlder, preferences, work, coordinator, pendingInputs, browserSignIns, service, agents, hapstack, routineRuns
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        selection = try? container.decodeIfPresent(ComposerConfiguration.Selection.self, forKey: .selection)
        discovery = try? container.decodeIfPresent(ComposerConfiguration.Catalog.self, forKey: .discovery)
        rev = try container.decodeIfPresent(Int64.self, forKey: .rev)
        instanceId = try container.decode(String.self, forKey: .instanceId)
        personasRevision = try? container.decodeIfPresent(String.self, forKey: .personasRevision)
        providerStartup = (try? container.decode([String: String].self, forKey: .providerStartup)) ?? [:]
        messages = try container.decode([Lossy<ChatMessage>].self, forKey: .messages).compactMap(\.value)
        preferences = try container.decode(Preferences.self, forKey: .preferences)
        // Older hosts return the public paging fields directly on the state object.
        if let nested = try? container.decode(History.self, forKey: .history) {
            history = nested
        } else if let hasOlder = try? container.decode(Bool.self, forKey: .hasOlder) {
            let cursor = try? container.decode(String.self, forKey: .cursor)
            history = History(hasOlder: hasOlder, cursor: hasOlder ? cursor : nil)
        } else {
            history = nil
        }
        work = ((try? container.decodeIfPresent([Lossy<Work>].self, forKey: .work)) ?? []).compactMap(\.value)
        coordinator = try? container.decodeIfPresent(Coordinator.self, forKey: .coordinator)
        pendingInputs = ((try? container.decodeIfPresent([Lossy<PendingRequest>].self, forKey: .pendingInputs)) ?? [])
            .compactMap(\.value)
        browserSignIns = ((try? container.decodeIfPresent([Lossy<BrowserSignIn>].self, forKey: .browserSignIns)) ?? []).compactMap(\.value)
        pullRequests = ((try? container.decodeIfPresent([Lossy<TaskSummary.PullRequest>].self, forKey: .pullRequests)) ?? []).compactMap(\.value)
        releases = ((try? container.decodeIfPresent([Lossy<Release>].self, forKey: .releases)) ?? []).compactMap(\.value)
        agents = try? container.decodeIfPresent(Agents.self, forKey: .agents)
        hapstack = try? container.decodeIfPresent(Hapstack.self, forKey: .hapstack)
        service = try? container.decodeIfPresent(Service.self, forKey: .service)
        routineRuns = ((try? container.decodeIfPresent([Lossy<ConversationRoutineRun>].self, forKey: .routineRuns)) ?? []).compactMap(\.value)
    }

    struct Agents: Decodable, Sendable {
        let agents: [Lossy<Agent>]
        let checkedAt: String?
        let paused: [Lossy<Agent>]?
        struct Unverified: Decodable, Sendable { let threadId: String }
        let unverified: [Unverified]?
        let errors: [Failure]?
        struct Failure: Decodable, Sendable { let environmentId: String?; let message: String }
        var all: [Agent] { (agents + (paused ?? [])).compactMap(\.value) }
    }

    struct History: Decodable, Sendable { let hasOlder: Bool; let cursor: String? }

    struct Preferences: Decodable, Sendable {
        let workerModel: ComposerConfiguration.Selection?
        let favoriteModels: [ComposerConfiguration.Selection]?
        let nickname: String?
        let theme: String?
        let palette, lightPalette, darkPalette: String?
        let color: String?
        let appearance: String?
        let motion: Bool?
        let hapstack, themeCssCanUndo: Bool?
        let themeCss: String?
        let customInstructions: String?
        let detailedReplies: Bool?
        let progressUpdates: Bool?
        let promptSuggestions: Bool?
    }

    struct Hapstack: Decodable, Sendable {
        let version, source: String?
        let contents: [String: [Item]]?
        let update: Update?
        let usage: Usage?
        struct Item: Decodable, Sendable { let name, title, description: String }
        struct Update: Decodable, Sendable { let status: String; let availableVersion, lastChecked, error: String? }
        struct Usage: Decodable, Sendable { let workerCount: Int; let lastSuppliedAt, lastVersion: String? }
    }

    struct Service: Decodable, Sendable { let version: String? }

    struct Work: Decodable, Identifiable, Sendable {
        let id: String
        let request: String?
        let kind: String?
        let source: Source?
        let run_id: String?
        let status: String
        let error: String?
        let updated_at: String?
        let activity: [Activity]?
        let threadActivity: [LiveThread.Activity]?
        let execution: Execution?
        struct Execution: Decodable, Sendable { let phase: String }
        struct Source: Decodable, Sendable { let backend: String? }
        struct Activity: Decodable, Sendable { let title: String; let status: String? }
    }

    struct Coordinator: Decodable, Sendable {
        let backend: String?
        let nativeClient: Bool?
        let composerCatalog: ComposerConfiguration.Catalog?
        let providerAccess: [ComposerConfiguration.ProviderAccess]?
        let resultPreviews: [Preview]?
        struct Preview: Decodable, Identifiable, Sendable { let id, displayWorkId, title: String }
        let resultCardDisplays: [Display]?
        struct Display: Decodable, Sendable { let workId: String; let pullRequests, releases: [String] }
        /// Each visible worker result message and the exact thread run that produced it.
        let workerResults: [WorkerResultLink]?
        struct WorkerResultLink: Decodable, Sendable {
            let messageId, environmentId, threadId, runId: String
            let title: String?
        }
        let worktreeCleanups: [WorktreeCleanup]?
        struct WorktreeCleanup: Decodable, Identifiable, Sendable {
            let id, messageId, title, status: String
            let reason: String?
        }
        let promptSuggestion: Suggestion?
        struct Suggestion: Decodable, Sendable { let threadId, runId, text: String }
        let session: Session?
        let pending: [PendingRequest]?
        let error: String?
        struct Session: Decodable, Sendable {
            let id: String
            let state: String
            let executing: Bool?
            let environmentId: String?
            let threadId: String?
            let activeWorkId: String?
            let activeRunId: String?
            /// What the running turn is doing now, such as "Searching the web…".
            let step: String?
            let stepStartedAt: String?
        }
    }
}
