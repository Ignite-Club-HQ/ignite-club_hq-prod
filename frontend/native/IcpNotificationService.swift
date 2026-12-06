import UserNotifications

final class IcpNotificationService: UNNotificationServiceExtension {
    override func didReceive(_ request: UNNotificationRequest,
                             withContentHandler finish: @escaping (UNNotificationContent) -> Void) {
        let data = request.content.userInfo
        let kinds: Set<String> = ["message_chat", "message_reply", "message_mention", "pitch_board_substitution"]
        guard data["ignite_backend"] as? String == "icp-dev", let kind = data["kind"] as? String, kinds.contains(kind),
              let account = data["recipient"] as? String, let id = data["notification_id"] as? String, id.hasSuffix("-" + account),
              let scope = data["preview_scope"] as? String, let binding = data["preview_binding"] as? String,
              kind != "pitch_board_substitution" || id == binding + "-" + account,
              let environment = data["preview_environment"] as? String,
              let payload = data["preview_cipher"] as? String,
              let body = try? IcpNativePreviewKeys.open(payload, account: account, environment: environment, scope: scope, binding: binding),
              let updated = request.content.mutableCopy() as? UNMutableNotificationContent else {
            finish(request.content)
            return
        }
        updated.body = body
        updated.categoryIdentifier = IcpNativePreviewKeys.category
        finish(updated)
    }
}
