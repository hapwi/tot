import Foundation
import JavaScriptCore

/// These pure functions are bundled from the desktop composer and have no native transport.
@MainActor
enum DesktopDraftRules {
    private static let rules: JSValue? = {
        guard let url = Bundle.main.url(forResource: "draft", withExtension: "js", subdirectory: "HostPanels"),
              let script = try? String(contentsOf: url, encoding: .utf8), let context = JSContext() else { return nil }
        context.evaluateScript(script)
        return context.objectForKeyedSubscript("TotDraft")
    }()

    /// Loading the bundled script creates a JavaScript context. Do it before the first send, not on its tap.
    static func prewarm() { _ = rules }

    static func addressesTot(_ text: String) -> Bool {
        rules?.invokeMethod("addressesTot", withArguments: [text])?.toBool() ?? false
    }

    static func route(_ text: String, names: [String: String], selected: String?, reply: ComposerDraft.ReplyReference?) throws -> (id: String?, selected: String?, command: Bool, create: Bool) {
        // Without personas, a selection or a persona reply, `personaInvocation` can only return an
        // ordinary or Act As creation result. Neither names a recipient or retains a selection.
        if names.isEmpty && selected == nil && reply?.personaID == nil && !text.hasPrefix("/act") { return (nil, nil, false, false) }
        guard let rules else { throw TotError.message("The bundled composer rules could not be loaded.") }
        var args: [Any] = [text, names.map { ["id": $0.key, "name": $0.value] }, selected as Any? ?? NSNull()]
        if let reply { args.append(reply.personaID as Any? ?? NSNull()) }
        guard let invocation = rules.invokeMethod("personaInvocation", withArguments: args),
              let value = invocation.toDictionary() as? [String: Any] else { throw TotError.message("Could not determine the recipient.") }
        let next = rules.invokeMethod("retainedPersonaSelection", withArguments: [invocation, selected as Any? ?? NSNull()])
        return (value["id"] as? String, next?.isString == true ? next?.toString() : nil, value["command"] != nil, value["type"] as? String == "create")
    }

    static func recipients(_ text: String, project: ProjectFolder?, personas: [PersonaSummary], direct: Bool) throws -> String {
        let scope = project.map { ["id": $0.id, "title": $0.title] }
        let list = personas.map { ["id": $0.id, "name": $0.name] }
        guard let result = rules?.invokeMethod("recipientText", withArguments: [text, scope as Any? ?? NSNull(), list, direct]),
              result.isString else { throw TotError.message("Could not determine the recipients.") }
        return result.toString()
    }

    /// Desktop `withActAs`: the hidden note that tells Tot about `/actas`, an addressed persona or
    /// the saved personas it may hand the request to. Ordinary text without personas is unchanged.
    static func actAs(_ text: String, personas: [PersonaSummary], selected: String?) throws -> String {
        if personas.isEmpty && selected == nil && !text.contains("/") { return text }
        guard let rules else { throw TotError.message("The bundled composer rules could not be loaded.") }
        let list: [[String: Any]] = personas.map {
            ["id": $0.id, "name": $0.name, "description": $0.description, "threadId": $0.threadId as Any? ?? NSNull()]
        }
        guard let result = rules.invokeMethod("actAsText", withArguments: [text, list, selected as Any? ?? NSNull()]),
              result.isString else { throw TotError.message("Could not determine the recipient.") }
        return result.toString()
    }

    static func text(_ text: String, context: Data?) throws -> String {
        guard let context else { return text }
        guard let records = try JSONSerialization.jsonObject(with: context) as? [[String: Any]],
              let result = rules?.invokeMethod("messageText", withArguments: [text, records]), result.isString else {
            throw TotError.message("The saved prompt context is unreadable.")
        }
        return result.toString()
    }
}
