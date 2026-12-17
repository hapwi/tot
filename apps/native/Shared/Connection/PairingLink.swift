import Foundation

/// Reads the private pairing link a Tot host creates: the host's origin with the invitation in the
/// fragment, `https://host/#tot-pair=<percent-encoded invitation JSON>`. The fragment is never sent
/// to a server. This mirrors `readPairingLink` in Tot's `src/desktop-support/pairing-link.ts`. Error messages
/// describe the problem and never include any part of the link.
enum PairingLink {
    static let maxLength = 8192

    static func parse(_ text: String, now: Date = .now) throws -> PairingInvitation {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw TotError.message("Paste the pairing link from your Tot host.") }
        guard !trimmed.hasPrefix("{") else {
            throw TotError.message("That is invitation data, not a pairing link. Copy the pairing link from your Tot host instead.")
        }
        guard trimmed.utf8.count <= maxLength else { throw TotError.message("That is too long to be a Tot pairing link.") }
        guard var components = URLComponents(string: trimmed), let scheme = components.scheme?.lowercased(),
              components.host?.isEmpty == false else {
            throw TotError.message("That is not a link. Copy the whole pairing link from your Tot host.")
        }
        guard scheme == "https" else {
            throw TotError.message("Pairing links must use HTTPS. Create the link on a host that is reachable over HTTPS.")
        }
        guard components.user == nil, components.password == nil, components.query == nil,
              components.path.isEmpty || components.path == "/" else {
            throw TotError.message("This is not a Tot pairing link. It has a path, query or credentials the host never adds.")
        }
        let fragment = components.percentEncodedFragment ?? ""
        components.percentEncodedFragment = nil
        guard let hostText = components.string else { throw TotError.message("That is not a valid link.") }
        let linkOrigin = try ConnectionRecord.canonicalOrigin(hostText)

        let prefix = "tot-pair="
        guard let part = fragment.split(separator: "&").first(where: { $0.hasPrefix(prefix) }),
              part.count > prefix.count else {
            throw TotError.message("This link has no pairing token. Create a new pairing link on your Tot host.")
        }
        guard let json = String(part.dropFirst(prefix.count)).removingPercentEncoding,
              json.utf8.count <= maxLength,
              let invitation = try? JSONDecoder().decode(PairingInvitation.self, from: Data(json.utf8)) else {
            throw TotError.message("The pairing token in this link could not be read. Create a new link on your Tot host.")
        }
        guard invitation.protocol == "tot-pairing-v1" else {
            throw TotError.message("This pairing link is from a different version of Tot. Update the app or the host.")
        }
        guard invitation.code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
              !invitation.instanceId.isEmpty else {
            throw TotError.message("The pairing token in this link is malformed. Create a new link on your Tot host.")
        }
        guard invitation.expiresAt > now.timeIntervalSince1970 * 1000 else {
            throw TotError.message("This pairing link has expired. Links last five minutes; create a new one on your Tot host.")
        }
        guard (try? ConnectionRecord.canonicalOrigin(invitation.origin)) == linkOrigin else {
            throw TotError.message("This link’s address does not match the host it was created for, so it was not used.")
        }
        guard (try? ConnectionRecord.canonicalOrigin(invitation.endpoint)) != nil else {
            throw TotError.message("This link points at an insecure or invalid host address, so it was not used.")
        }
        return invitation
    }
}
