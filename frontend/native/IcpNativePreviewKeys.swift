import CryptoKit
import Foundation
import Security

enum IcpNativePreviewKeys {
    struct Installation: Codable, Equatable {
        var account: String
        var environment: String
        var key: Data
        var auth: Data
    }
    enum Failure: Error { case unavailable }
    static let category = "IGNITE_ICP_PRIVATE_PREVIEW"

    static func query() throws -> [String: Any] {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "IcpPreviewKeychainGroup") as? String,
              !group.isEmpty, !group.hasPrefix("$(") else { throw Failure.unavailable }
        return [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "IgniteIcpNativePreview",
                kSecAttrAccount as String: "installation", kSecAttrAccessGroup as String: group]
    }

    static func load() throws -> Installation? {
        var item = try query()
        item[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(item as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw Failure.unavailable }
        return try JSONDecoder().decode(Installation.self, from: data)
    }

    static func bind(_ account: String, environment: String) throws -> [String: String] {
        guard account.range(of: "^[a-z0-9-]{1,80}$", options: .regularExpression) != nil,
              environment == "dev" || environment == "prod" else { throw Failure.unavailable }
        let current = try load()
        let installation: Installation
        if let current, current.account == account, current.environment == environment {
            installation = current
        } else {
            var item = try query()
            if let current { try retire(current.account) }
            let secret = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }
            installation = Installation(account: account, environment: environment,
                key: P256.KeyAgreement.PrivateKey().rawRepresentation, auth: secret)
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            item[kSecValueData as String] = try JSONEncoder().encode(installation)
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw Failure.unavailable }
        }
        let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: installation.key)
        return ["p256dh": encode64(key.publicKey.x963Representation), "auth": "native-preview-v2:" + encode64(installation.auth)]
    }

    static func retire(_ account: String) throws {
        guard try load()?.account == account else { return }
        let status = SecItemDelete(try query() as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.unavailable }
    }

    static func open(_ payload: String, account: String, environment: String, scope: String, binding: String) throws -> String? {
        guard let installation = try load(), installation.account == account, installation.environment == environment,
              payload.range(of: "^[A-Za-z0-9_-]{136,1600}$", options: .regularExpression) != nil,
              let record = decode64(payload), record.count > 102,
              Array(record[16...20]) == [0, 0, 16, 0, 65] else { return nil }
        let localKey = try P256.KeyAgreement.PrivateKey(rawRepresentation: installation.key)
        let sender = record.subdata(in: 21..<86)
        let publicKey = try P256.KeyAgreement.PublicKey(x963Representation: sender)
        let secret = try localKey.sharedSecretFromKeyAgreement(with: publicKey)
        let ikm = secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: installation.auth,
            sharedInfo: Data("WebPush: info\0".utf8) + localKey.publicKey.x963Representation + sender, outputByteCount: 32)
        let salt = record.prefix(16)
        let key = HKDF<SHA256>.deriveKey(inputKeyMaterial: ikm, salt: salt,
            info: Data("Content-Encoding: aes128gcm\0".utf8), outputByteCount: 16)
        let nonce = HKDF<SHA256>.deriveKey(inputKeyMaterial: ikm, salt: salt,
            info: Data("Content-Encoding: nonce\0".utf8), outputByteCount: 12)
        let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce.withUnsafeBytes { Data($0) }),
            ciphertext: record.dropFirst(86).dropLast(16), tag: record.suffix(16))
        let text = try AES.GCM.open(box, using: key)
        guard text.last == 2, let values = try JSONSerialization.jsonObject(with: text.dropLast()) as? [Any],
              values.count == 5, values[0] as? String == account, values[1] as? String == scope,
              values[2] as? String == binding, let preview = values[3] as? String,
              let expires = values[4] as? Double, !preview.isEmpty, preview.utf16.count <= 280 else { return nil }
        let now = Date().timeIntervalSince1970 * 1000
        guard expires >= now, expires <= now + 360_000, try load() == installation else { return nil }
        return preview
    }

    private static func encode64(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    private static func decode64(_ data: String) -> Data? {
        let ordinary = data.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        return Data(base64Encoded: ordinary + String(repeating: "=", count: (4 - ordinary.count % 4) % 4))
    }
}
