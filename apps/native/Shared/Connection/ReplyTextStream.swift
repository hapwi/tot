import Foundation

/// Restores whole reply text from a subscription that sends only what grew.
///
/// The host marks a shortened event with `textBaseSequence`, the event it extends, and `textBase`,
/// the UTF-8 length of that text. Messages and turn items mirror the same reply, so each keeps its
/// own base. Unmarked events carry whole text, which is all an older host sends. Start a new stream
/// for each subscription.
struct ReplyTextStream {
    private var held: [String: (id: String, sequence: Int, text: String)] = [:]

    /// Nil when any event extends text that is not held here.
    mutating func restore(_ values: [Any]) -> [Any]? {
        var values = values
        for index in values.indices {
            guard var item = values[index] as? [String: Any] else { continue }
            if item["kind"] as? String == "snapshot" { held.removeAll(); continue }
            let base = item.removeValue(forKey: "textBase")
            let after = item.removeValue(forKey: "textBaseSequence")
            guard var event = item["event"] as? [String: Any], let type = event["type"] as? String,
                  var payload = event["payload"] as? [String: Any], payload["role"] as? String == "assistant",
                  let id = payload["id"] as? String, var text = payload["text"] as? String else {
                if base != nil || after != nil { return nil }
                continue
            }
            let sequence = (item["sequence"] as? NSNumber)?.intValue ?? -1
            if base != nil || after != nil {
                guard let length = (base as? NSNumber)?.intValue, let extended = (after as? NSNumber)?.intValue,
                      let prior = held[type], prior.id == id, prior.sequence == extended, sequence > extended,
                      prior.text.utf8.count == length else { return nil }
                text = prior.text + text
                payload["text"] = text
                event["payload"] = payload
                item["event"] = event
                values[index] = item
            }
            text.makeContiguousUTF8()
            held[type] = (id, sequence, text)
        }
        return values
    }
}
