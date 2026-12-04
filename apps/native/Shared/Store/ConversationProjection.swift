import Foundation
import JavaScriptCore

struct ConversationWindow: Decodable, Sendable {
    let steerableRunId: String?
    let messages: [ChatMessage]
    let observed: [String]
    let runs: [Run]
    let historyCursor: String?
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
    private typealias HistoryReceipt = AsyncStream<Bool>.Continuation
    private enum Input: Sendable {
        case batch(Data)
        case visual(Data, ConversationVisual.Lookup)
        case personas(Data)
        case history(Data, String, HistoryReceipt)
    }
    private let input: AsyncStream<Input>.Continuation
    private let processing: Task<Void, Never>
    private var historyReceipt: HistoryReceipt?

    init(target: ConversationTarget, update: @escaping @MainActor @Sendable (ConversationWindow) -> Void) {
        let (events, continuation) = AsyncStream<Input>.makeStream()
        input = continuation
        processing = Task.detached(priority: .userInitiated) {
            guard let url = Bundle.main.url(forResource: "thread", withExtension: "js", subdirectory: "HostPanels"),
                  let script = try? String(contentsOf: url, encoding: .utf8), let context = JSContext() else {
                continuation.finish()
                return
            }
            context.evaluateScript(script)
            let projection = context.objectForKeyedSubscript("TotThread")
            for await event in events {
                guard !Task.isCancelled else { return }
                let result: JSValue?
                let receipt: HistoryReceipt?
                switch event {
                case .batch(let data):
                    receipt = nil
                    result = projection?.invokeMethod("receiveBatch", withArguments: [String(decoding: data, as: UTF8.self), target.threadId, target.environmentId])
                case .visual(let data, let lookup):
                    receipt = nil
                    result = projection?.invokeMethod("receiveVisual", withArguments: [String(decoding: data, as: UTF8.self), lookup.threadId, lookup.itemId, target.environmentId])
                case .personas(let data):
                    receipt = nil
                    result = projection?.invokeMethod("receivePersonas", withArguments: [String(decoding: data, as: UTF8.self), target.environmentId])
                case .history(let data, let cursor, let history):
                    receipt = history
                    result = projection?.invokeMethod("receiveHistory", withArguments: [String(decoding: data, as: UTF8.self), cursor, target.environmentId])
                }
                defer { receipt?.finish() }
                guard result?.isString == true, let json = result?.toString(),
                      let window = try? JSONDecoder().decode(ConversationWindow.self, from: Data(json.utf8)) else { continue }
                await update(window)
                receipt?.yield(true)
            }
        }
    }

    func receiveBatch(_ batch: Data) { input.yield(.batch(batch)) }
    func receiveVisual(_ item: Data, lookup: ConversationVisual.Lookup) { input.yield(.visual(item, lookup)) }
    func receivePersonas(_ profiles: [PersonaProfile]) {
        struct Evidence: Encodable { let id, name, updatedAt: String }
        let entries = profiles.map { Evidence(id: $0.id, name: $0.name, updatedAt: $0.updatedAt) }
        if let data = try? JSONEncoder().encode(entries) { input.yield(.personas(data)) }
    }
    func prependHistory(_ data: Data, before cursor: String) async -> Bool {
        guard historyReceipt == nil else { return false }
        let (result, receipt) = AsyncStream<Bool>.makeStream()
        historyReceipt = receipt
        defer { historyReceipt = nil; receipt.finish() }
        guard case .enqueued = input.yield(.history(data, cursor, receipt)) else { return false }
        for await accepted in result { return accepted }
        return false
    }

    func close() {
        input.finish(); processing.cancel()
        historyReceipt?.finish()
    }
}
