import Foundation

extension ProtocolChecks {
    static func fidelity() throws {
        let grant = ConnectionRecord(endpoint: "https://tot.example", instanceId: "i", origin: "https://tot.example",
                                     deviceId: "device", accessToken: "fixture-not-a-token", expiresAt: 2000, scopes: ["read", "chat:write"])
        let readOnly = ConnectionRecord(endpoint: grant.endpoint, instanceId: "i", origin: grant.origin,
                                        deviceId: "device", accessToken: "fixture-not-a-token", expiresAt: 2000, scopes: ["read"])
        func eligibility(_ connection: ConnectionRecord?, verified: Bool = true, pairing: Bool = false,
                         busy: Bool = false, uploading: Bool = false, pending: Bool = false,
                         text: String = "Hello", photos: Int = 0, now: Double = 1000) -> SendAvailability {
            .evaluate(connection: connection, verifiedHost: verified, pairingRequired: pairing,
                      busy: busy, uploading: uploading, pending: pending, text: text, photos: photos, now: now)
        }
        // A healthy authenticated HTTP projection permits submission while SSE reconnects.
        // No display-phase string and no running-worker flag can silently disable it.
        check(eligibility(grant) == .ready)
        check(eligibility(nil).reason != nil)
        check(eligibility(readOnly).reason?.contains("read-only") == true)
        check(eligibility(grant, now: 2000).reason?.contains("expired") == true)
        check(eligibility(grant, pairing: true).reason != nil)
        check(eligibility(grant, verified: false).reason != nil)
        check(eligibility(grant, pending: true).reason?.contains("receipt") == true)
        check(eligibility(grant, busy: true).reason != nil && eligibility(grant, uploading: true).reason != nil)
        check(eligibility(grant, text: "  \n") == .empty)
        check(eligibility(grant, text: "", photos: 1) == .ready)
        check(eligibility(grant, text: String(repeating: "🦉", count: 15001)).reason?.contains("30,000") == true)
        let submission = ComposerDraft.Submission(id: "stable-id", text: "Hello\nworld", photos: ["photo-id"], replyTo: nil)
        let payload = submission.payload
        check(payload["id"] as? String == "stable-id" && payload["text"] as? String == "Hello\nworld")
        check(payload["photos"] as? [String] == ["photo-id"] && payload.count == 3)
        let restored = try JSONDecoder().decode(ComposerDraft.Submission.self, from: JSONEncoder().encode(submission))
        check(restored.payload["id"] as? String == "stable-id", "Retry retains the exact id accepted by /api/message.")
        print("Send eligibility: authenticated HTTP, scopes, expiry, pending receipt, upload, UTF-16 limit, stable submission payload: passed")

        let reply = ComposerDraft.Submission(id: "stable-id", text: "Yes", photos: [], replyTo: "assistant-1")
        check(reply.payload["replyTo"] as? String == "assistant-1" && reply.payload.count == 4, "/api/message takes a reply message id string.")
        let task = TaskReference(taskId: "work-1", title: "Fix <dock>", projectId: nil, project: "Tot", workIds: ["work-1"], threadIds: [])
        let wire = TaskReference.attach("Check this ", task)
        check(wire.hasPrefix("Check this \n\n<tot-task-reference>{") && wire.hasSuffix("}</tot-task-reference>"))
        check(wire.contains(#"Fix \u003cdock>"#), "Like the web, < in the reference JSON is escaped.")
        check(TaskReference.split(wire).reference == task && TaskReference.split(wire).text == "Check this")
        check(TaskReference.attach("", task).hasPrefix("\n\n<tot-task-reference>"), "Attachment-only drafts keep the web suffix shape.")
        check(TaskReference.split("plain <tot-task-reference>not json</tot-task-reference>").reference == nil)
        var draft = ComposerDraft(); draft.reply = .init(messageId: "assistant-1", excerpt: "Hi"); draft.task = task
        let saved = try JSONDecoder().decode(ComposerDraft.self, from: JSONEncoder().encode(draft))
        check(saved.reply == draft.reply && saved.task == task, "Reply and task references persist with the draft.")
        let older = try JSONDecoder().decode(ComposerDraft.self, from: Data(#"{"text":"old","photos":[]}"#.utf8))
        check(older.task == nil && older.reply == nil, "Drafts saved before references still load.")
        print("References: reply id payload, web task suffix round trip, draft persistence: passed")

        let document = MarkdownDocument("# Heading\n\n> **Quoted** [link](https://tot.example)\n>\n> second paragraph\n\n```swift\nlet literal = \"**not emphasis**\"\n```\n\n- item\n- two")
        check(document.blocks.count == 4)
        check(document.blocks[0].kind == .heading(1, "Heading"))
        if case .quote(let children) = document.blocks[1].kind {
            check(children.count == 2)
            check(children[0].kind == .paragraph("**Quoted** [link](https://tot.example)"))
        } else { check(false, "Quote markers must become a quote block.") }
        check(document.blocks[2].kind == .code("swift", "let literal = \"**not emphasis**\""))
        check(document.blocks[3].kind == .list(["• item", "• two"]))
        check(MarkdownDocument("```\npartial streamed code").blocks[0].kind == .code("", "partial streamed code"))
        let inline = try AttributedString(markdown: "[Host](https://tot.example) and `code`", options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        check(inline.runs.contains { $0.link?.absoluteString == "https://tot.example" })
        print("Markdown: block quote separation, headings, literal fenced and partial streamed code, lists, native links: passed")

        let still = CompanionMotion.sample(seconds: 2.233, working: true, moving: false)
        check(still.scaleX == 1 && still.scaleY == 1 && still.blink == 1 && still.glance == 0 && still.rotation == 0)
        let blink = CompanionMotion.sample(seconds: 11 * 0.203, working: false, moving: true)
        check(abs(blink.blink - 0.08) < 0.0001)
        let breath = CompanionMotion.sample(seconds: 2.5, working: false, moving: true)
        let working = CompanionMotion.sample(seconds: 2.5, working: true, moving: true)
        check(abs(breath.scaleY - 1.014) < 0.0001 && abs(working.scaleY - 1.028) < 0.0001)
        let glance = CompanionMotion.sample(seconds: 13 * 0.3, working: false, moving: true)
        check(abs(glance.glance + 0.026) < 0.0001)
        print("Companion: web cycle keyframes, blink, breathing, working amplitude, glance, motion-off neutral pose: passed")

        let sample = #"{"instanceId":"i","messages":[],"preferences":{},"selection":{"providerId":"codex","modelId":"sol","options":{"reasoningEffort":"low","fastMode":true}},"coordinator":{"backend":"tot-t3","composerCatalog":{"providers":[{"providerInstanceId":"codex","models":[{"id":"sol","label":"Sol","options":[{"id":"reasoningEffort","label":"Reasoning","type":"select","options":[{"id":"low","label":"Low"}],"currentValue":"low"}]}]}]}}}"#
        let state = try JSONDecoder().decode(BackendState.self, from: Data(sample.utf8))
        check(state.selection?.options?["fastMode"] == .flag(true))
        check(state.coordinator?.composerCatalog?.providers.first?.models.first?.options?.first?.options?.first?.id == "low")
        print("Composer catalog: exact host model IDs, string and boolean settings: passed")
    }
}
