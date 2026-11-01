import Foundation

/// HTTP submission authorization is separate from the health of the live-update stream.
enum SendAvailability: Equatable {
    case ready, empty
    case blocked(String)

    static func evaluate(connection: ConnectionRecord?, verifiedHost: Bool, pairingRequired: Bool,
                         busy: Bool, uploading: Bool, pending: Bool, text: String, photos: Int,
                         now: Double = Date().timeIntervalSince1970 * 1000) -> Self {
        guard let connection else { return .blocked("Connect to your Tot host to send messages.") }
        guard connection.expiresAt > now, !pairingRequired else { return .blocked("Device access expired or was revoked. Pair again in Settings.") }
        guard connection.canChat else { return .blocked("This device has read-only access. Create a chat-enabled pairing link on the host.") }
        guard verifiedHost else { return .blocked("Waiting for an authenticated response from your Tot host.") }
        guard !pending else { return .blocked("Check the saved message receipt before sending another message.") }
        guard !busy else { return .blocked("Finishing the current request…") }
        guard !uploading else { return .blocked("Wait for your attachment to finish uploading.") }
        guard text.utf16.count <= 30000 else { return .blocked("Messages can contain at most 30,000 characters.") }
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || photos > 0 else { return .empty }
        return .ready
    }

    var reason: String? { if case .blocked(let reason) = self { reason } else { nil } }
}
