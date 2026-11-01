import Foundation

actor DraftWriter {
    static let shared = DraftWriter()
    private var revisions: [String: UInt64] = [:]

    func save(_ draft: ComposerDraft, instance: String, revision: UInt64) throws {
        guard revision > revisions[instance, default: 0] else { return }
        try draft.save(for: instance)
        revisions[instance] = revision
    }
}
