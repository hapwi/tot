import Foundation
import JavaScriptCore

struct ConversationWindow: Decodable, Sendable {
    let steerableRunId: String?
    let messages: [ChatMessage]
    let observed: [String]
    let runs: [Run]
    struct Run: Decodable, Sendable {
        let id, status: String
        let userMessageId: String?
        var isWorking: Bool { ["preparing", "starting", "running"].contains(status) }
    }
    var active: Run? { runs.last(where: \.isWorking) }
    /// Active delegated children of this conversation; they can outlive the parent turn.
    let children: [Child]?
    struct Child: Decodable, Sendable, Identifiable, Equatable {
        let id, title, status: String
        let childThreadId: String?
    }
}

/// Process snapshots and deltas in wire order off the UI actor, using desktop's projection rules.
@MainActor final class ConversationProjection {
    private let input: AsyncStream<Data>.Continuation
    private let processing: Task<Void, Never>

    init(target: ConversationTarget, update: @escaping @MainActor @Sendable (ConversationWindow) -> Void) {
        let (events, continuation) = AsyncStream<Data>.makeStream()
        input = continuation
        processing = Task.detached(priority: .userInitiated) {
            guard let url = Bundle.main.url(forResource: "thread", withExtension: "js", subdirectory: "HostPanels"),
                  let script = try? String(contentsOf: url, encoding: .utf8), let context = JSContext() else { return }
            context.evaluateScript(script)
            let projection = context.objectForKeyedSubscript("TotThread")
            for await event in events {
                guard !Task.isCancelled else { return }
                let result = projection?.invokeMethod("receive", withArguments: [String(decoding: event, as: UTF8.self), target.threadId, target.environmentId])
                guard result?.isString == true, let json = result?.toString(),
                      let window = try? JSONDecoder().decode(ConversationWindow.self, from: Data(json.utf8)) else { continue }
                await update(window)
            }
        }
    }

    func receive(_ event: Data) { input.yield(event) }
    func close() { input.finish(); processing.cancel() }
}
