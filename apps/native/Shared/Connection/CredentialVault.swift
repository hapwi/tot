import Foundation
import Security

@MainActor
enum CredentialVault {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "Tot.Native.Connection",
        kSecAttrAccount as String: "paired-backend"
    ]

    static func read() throws -> ConnectionRecord? {
        var request = query
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else {
            if status == errSecInteractionNotAllowed {
                throw TotError.message("Unlock this \(TotPlatform.deviceName) to read the saved connection.")
            }
            throw TotError.message("Secure storage is unavailable (\(status)). Reopen the signed Tot app.")
        }
        return try JSONDecoder().decode(ConnectionRecord.self, from: data)
    }

    static func save(_ record: ConnectionRecord) throws {
        let data = try JSONEncoder().encode(record)
        let changes: [String: Any] = [kSecValueData as String: data]
        var status = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
        if status == errSecItemNotFound {
            var item = query
            item[kSecValueData as String] = data
            #if os(iOS)
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            #endif
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw TotError.message("The connection could not be saved in Keychain.") }
    }

    static func remove() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw TotError.message("The connection could not be removed from Keychain.")
        }
    }
}
