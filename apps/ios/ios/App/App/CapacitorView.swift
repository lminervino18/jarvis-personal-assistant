import SwiftUI
import Capacitor
import WebKit

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        JarvisViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

final class JarvisViewController: CAPBridgeViewController {
    private var frameGuard: TrustedFrameGuard?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(JarvisPlugin())
        hideFormAccessoryBar()
        guard let bridge = bridge as? CapacitorBridge,
              let webView = bridge.webView,
              let host = bridge.config.serverURL.host else { return }
        let handler = bridge.webViewDelegationHandler
        let guardHandler = TrustedFrameGuard(host: host, target: handler)
        let controller = webView.configuration.userContentController
        controller.removeScriptMessageHandler(forName: "bridge")
        controller.add(guardHandler, name: "bridge")
        webView.uiDelegate = guardHandler
        frameGuard = guardHandler
    }

    private func hideFormAccessoryBar() {
        let selector = #selector(getter: UIResponder.inputAccessoryView)
        guard let contentView = NSClassFromString(["WK", "Content", "View"].joined()),
              let method = class_getInstanceMethod(contentView, selector),
              method != class_getInstanceMethod(UIResponder.self, selector) else { return }
        let noBar: @convention(block) (AnyObject) -> UIView? = { _ in nil }
        method_setImplementation(method, imp_implementationWithBlock(noBar))
    }
}

final class TrustedFrameGuard: NSObject, WKScriptMessageHandler, WKUIDelegate {
    private let host: String
    private weak var target: WebViewDelegationHandler?

    init(host: String, target: WebViewDelegationHandler) {
        self.host = host
        self.target = target
    }

    private func isTrusted(_ frame: WKFrameInfo) -> Bool {
        frame.isMainFrame && frame.securityOrigin.protocol == "https" && frame.securityOrigin.host == host
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard isTrusted(message.frameInfo) else { return }
        target?.userContentController(userContentController, didReceive: message)
    }

    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(isTrusted(frame) && type == .microphone ? .grant : .deny)
    }

    override func responds(to aSelector: Selector!) -> Bool {
        super.responds(to: aSelector) || (target?.responds(to: aSelector) ?? false)
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        target?.responds(to: aSelector) == true ? target : nil
    }
}
