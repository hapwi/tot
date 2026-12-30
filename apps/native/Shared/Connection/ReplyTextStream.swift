import Foundation

/// Restores whole reply text from a subscription that sends only what grew.
///
/// The host marks a shortened event with `textBase`, the UTF-8 length it extends. Messages and
/// turn items mirror the same reply, so each keeps its own base. Unmarked events carry whole text,
/// which is all an older host sends. Start a new stream for each subscription.
struct ReplyTextStream {
    private var held: [String: (id: String, text: String)] = [:]

    /// Nil when any event extends text that is not held here.
    mutating func restore(_ values: [Any]) -> [Any]? {
        var values = values
        for index in values.indices {
            guard var item = values[index] as? [String: Any] else { continue }
            if item["kind"] as? String == "snapshot" { held.removeAll(); continue }
            let base = item.removeValue(forKey: "textBase")
            guard var event = item["event"] as? [String: Any], let type = event["type"] as? String,
                  var payload = event["payload"] as? [String: Any], payload["role"] as? String == "assistant",
                  let id = payload["id"] as? String, var text = payload["text"] as? String else {
                if base != nil { return nil }
                continue
            }
            if let base {
                guard let length = (base as? NSNumber)?.intValue, let prior = held[type],
                      prior.id == id, prior.text.utf8.count == length else { return nil }
                text = prior.text + text
                payload["text"] = text
                event["payload"] = payload
                item["event"] = event
                values[index] = item
            }
            text.makeContiguousUTF8()
            held[type] = (id, text)
        }
        return values
    }
}
