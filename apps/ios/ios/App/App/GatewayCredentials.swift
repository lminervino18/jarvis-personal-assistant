import Foundation
import Security

/// The phone token and the server the app hands to its share extension, kept in the keychain both read
/// through the App Group. The token only lets them send what the owner shares (`/api/phone/*`).
enum GatewayCredentials {
    static let group = "group.com.lminervino18.jarvis"

    struct Value: Codable {
        let origin: URL
        let token: String
    }

    static func read() -> Value? {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return try? JSONDecoder().decode(Value.self, from: data)
    }

    static func save(_ value: Value) -> Bool {
        guard let data = try? JSONEncoder().encode(value) else { return false }
        SecItemDelete(item as CFDictionary)
        var entry = item
        entry[kSecValueData as String] = data
        entry[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        return SecItemAdd(entry as CFDictionary, nil) == errSecSuccess
    }

    static func clear() {
        SecItemDelete(item as CFDictionary)
    }

    private static var item: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.lminervino18.jarvis.gateway",
            kSecAttrAccount as String: "phone",
            kSecAttrAccessGroup as String: group,
        ]
    }
}
