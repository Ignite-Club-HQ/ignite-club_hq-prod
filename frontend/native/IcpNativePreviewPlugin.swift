import Capacitor
import Foundation
import UserNotifications

@objc(IcpNativePreviewPlugin)
public final class IcpNativePreviewPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "IcpNativePreviewPlugin"
    public let jsName = "IcpForegroundPush"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "registerPreviewKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "retirePreviewKey", returnType: CAPPluginReturnPromise),
    ]

    @objc func registerPreviewKey(_ call: CAPPluginCall) {
        guard let account = call.getString("account"), let environment = call.getString("environment") else {
            call.reject("Missing account or environment")
            return
        }
        do { call.resolve(try IcpNativePreviewKeys.bind(account, environment: environment)) }
        catch { call.reject("Private preview key unavailable") }
    }

    @objc func retirePreviewKey(_ call: CAPPluginCall) {
        guard let account = call.getString("account") else { call.reject("Missing account"); return }
        do {
            try IcpNativePreviewKeys.retire(account)
            let center = UNUserNotificationCenter.current()
            center.getDeliveredNotifications { entries in
                let owned = entries.filter {
                    $0.request.content.categoryIdentifier == IcpNativePreviewKeys.category &&
                    $0.request.content.userInfo["recipient"] as? String == account
                }.map { $0.request.identifier }
                center.removeDeliveredNotifications(withIdentifiers: owned)
                call.resolve()
            }
        } catch { call.reject("Private preview key retirement failed") }
    }
}
