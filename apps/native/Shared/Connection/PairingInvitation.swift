import Foundation

struct PairingInvitation: Decodable {
    let `protocol`: String
    let endpoint: String
    let instanceId: String
    let origin: String
    let code: String
    let expiresAt: Double

    /// The host the invitation will be redeemed with, for showing before connecting.
    var host: String { (try? ConnectionRecord.canonicalOrigin(endpoint)) ?? endpoint }

    /// Redeems the one-use code at the host named in the link. The host binds it to `origin`, the
    /// instance and a five-minute expiry, and rejects a second use.
    @MainActor
    func exchange() async throws -> ConnectionRecord {
        let supplied = try ConnectionRecord.canonicalOrigin(endpoint)
        let approvedOrigin = try ConnectionRecord.canonicalOrigin(origin)
        guard self.protocol == "tot-pairing-v1", !instanceId.isEmpty,
              expiresAt > Date().timeIntervalSince1970 * 1000,
              code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
              let address = URL(string: supplied + "/pairing/exchange") else {
            throw TotError.message("This pairing link has expired or is not valid. Create a new one on your Tot host.")
        }
        var request = URLRequest(url: address)
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(approvedOrigin, forHTTPHeaderField: "Origin")
        request.setValue(instanceId, forHTTPHeaderField: "X-Tot-Instance")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["code": code, "deviceLabel": TotPlatform.deviceLabel])
        let session = URLSession(configuration: .ephemeral, delegate: NoRedirectDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let result: (Data, URLResponse)
        do { result = try await session.data(for: request) }
        catch {
            throw TotError.message("Could not reach \(supplied). Check the network or Tailscale on this device. If it keeps failing, create a new pairing link.")
        }
        let (data, response) = result
        guard let http = response as? HTTPURLResponse else { throw TotError.message("The host returned an invalid response.") }
        guard http.statusCode == 201 else {
            switch http.statusCode {
            case 401: throw TotError.message("This pairing link has expired or was already used. Create a new one on your Tot host.")
            case 403: throw TotError.message("The host did not approve this link for this app. Create a new link on your Tot host.")
            default: throw TotError.message("Pairing failed (HTTP \(http.statusCode)). Create a new pairing link and try again.")
            }
        }
        guard let record = try? JSONDecoder().decode(ConnectionRecord.self, from: data),
              record.endpoint == supplied, record.instanceId == instanceId, record.origin == approvedOrigin,
              http.value(forHTTPHeaderField: "X-Tot-Instance") == instanceId,
              record.scopes.contains("read"),
              record.expiresAt.map({ $0 > Date().timeIntervalSince1970 * 1000 }) ?? true,
              record.accessToken.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
            throw TotError.message("The host’s pairing response did not match this link, so it was not saved.")
        }
        return record
    }
}
