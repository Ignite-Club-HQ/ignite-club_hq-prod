import UIKit
import WebKit
import Capacitor

// No content or club/account identity is persisted: only the last chrome colour.
enum IgniteAppearance {
    static let colorKey = "IgniteChromeColor"
    static let darkKey = "IgniteChromeDark"
    static let modeKey = "IgniteChromeMode"
    static func initial(traits: UITraitCollection) -> (UIColor, Bool) {
        let defaults = UserDefaults.standard
        let mode = defaults.string(forKey: modeKey) ?? "light"
        let savedDark = defaults.bool(forKey: darkKey)
        let dark = mode == "system" ? traits.userInterfaceStyle == .dark : savedDark
        let fallback = dark ? "#0d1210" : "#f5f6f7"
        let savedColor = mode == "system" && dark != savedDark ? nil : defaults.string(forKey: colorKey)
        return (UIColor.capacitor.color(fromHex: savedColor ?? fallback)
                ?? .systemBackground, dark)
    }
    @MainActor
    static func paint(_ controller: CAPBridgeViewController, color: UIColor, dark: Bool) {
        controller.view.backgroundColor = color
        controller.view.window?.backgroundColor = color
        controller.webView?.isOpaque = false
        controller.webView?.backgroundColor = color
        controller.webView?.scrollView.backgroundColor = color
        if #available(iOS 15.0, *) { controller.webView?.underPageBackgroundColor = color }
        controller.statusBarStyle = dark ? .lightContent : .darkContent
        controller.setNeedsStatusBarAppearanceUpdate()
    }
}

@objc(IgniteAppearancePlugin)
public class IgniteAppearancePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "IgniteAppearancePlugin"
    public let jsName = "IgniteAppearance"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "setAppearance", returnType: CAPPluginReturnPromise)]
    @objc func setAppearance(_ call: CAPPluginCall) {
        guard let value = call.getString("color"), let color = UIColor.capacitor.color(fromHex: value),
              let dark = call.getBool("dark") else { call.reject("Invalid appearance"); return }
        let persist = call.getBool("persist") ?? true
        let mode = call.getString("mode") ?? "light"
        DispatchQueue.main.async {
            guard let controller = self.bridge?.viewController as? CAPBridgeViewController else {
                call.reject("Native appearance unavailable"); return
            }
            IgniteAppearance.paint(controller, color: color, dark: dark)
            if persist {
                UserDefaults.standard.set(value, forKey: IgniteAppearance.colorKey)
                UserDefaults.standard.set(dark, forKey: IgniteAppearance.darkKey)
                UserDefaults.standard.set(mode, forKey: IgniteAppearance.modeKey)
            }
            call.resolve()
        }
    }
}

class IgniteBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        let (color, dark) = IgniteAppearance.initial(traits: traitCollection)
        IgniteAppearance.paint(self, color: color, dark: dark)
        // CSS already reserves env(safe-area-inset-top); UIKit must not add it again.
        webView?.scrollView.contentInsetAdjustmentBehavior = .never
        if #available(iOS 26.0, *) { webView?.scrollView.topEdgeEffect.isHidden = true }
        bridge?.registerPluginInstance(IgniteAppearancePlugin())
        // Before web assets/React load, resolve the same app-theme preference as next-themes.
        // Install on the final controller: Capacitor replaces the configuration's controller.
        let script = """
        (() => {
          let mode = 'light';
          try { mode = localStorage.getItem('app-theme') || 'light'; } catch {}
          const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
          document.documentElement.classList.toggle('dark', dark);
          document.documentElement.classList.toggle('light', !dark);
          document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
        })();
        """
        webView?.configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // Capacitor StatusBar resets its static defaults on this callback.
        let (color, dark) = IgniteAppearance.initial(traits: traitCollection)
        IgniteAppearance.paint(self, color: color, dark: dark)
    }
}
