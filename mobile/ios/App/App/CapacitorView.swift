import SwiftUI
import UIKit
import WebKit
import Capacitor

struct CapacitorView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> ShellViewController {
        ShellViewController()
    }

    func updateUIViewController(_ vc: ShellViewController, context: Context) {}
}

final class ShellWebView: WKWebView {
    // 网页输入框的键盘辅助条（上一个 / 下一个 / 完成）会来问这里，给空就不显示
    override var inputAccessoryView: UIView? { nil }
}

final class ShellViewController: CAPBridgeViewController, WKScriptMessageHandler {
    private static let messageName = "inkstoneShell"
    // 存一份网页里选的外观，下次冷启动在网页加载前就能用上
    private static let themeKey = "inkstone.shell.theme"

    // data-theme 由网页在 head 里和切换外观时写入，跟着它读用户的选择。
    // iOS 没有 navigator.vibrate，补一个：短震一下，传数组当提醒。
    private static let pageScript = """
    (function () {
      var post = function (message) { window.webkit.messageHandlers.inkstoneShell.postMessage(message); };
      navigator.vibrate = function (pattern) {
        if (Array.isArray(pattern)) post({ haptic: 'notice' });
        else if (pattern > 0) post({ haptic: pattern > 20 ? 'medium' : 'light' });
        return true;
      };
      new MutationObserver(function () {
        try { post({ theme: localStorage.getItem('inkstone.remote.theme') || 'system' }); } catch (e) {}
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    })();
    """

    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        ShellWebView(frame: frame, configuration: configuration)
    }

    override func capacitorDidLoad() {
        guard let webView = webView else { return }

        let background = UIColor(named: "LaunchBackground")
        webView.backgroundColor = background
        webView.scrollView.backgroundColor = background

        // 高度已由 App.swift 按键盘缩好；WKWebView 再按键盘调一遍会多出一截空白，官方 Keyboard 插件也是这样摘掉的
        for name in [
            UIResponder.keyboardWillShowNotification,
            UIResponder.keyboardWillHideNotification,
            UIResponder.keyboardWillChangeFrameNotification,
            UIResponder.keyboardDidChangeFrameNotification
        ] {
            NotificationCenter.default.removeObserver(webView, name: name, object: nil)
        }

        // 不用 allowsBackForwardNavigationGestures：它自带一层切页动画，还多出右边缘的「前进」，网页关掉的层没法再前进回来
        let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgePanned(_:)))
        edge.edges = .left
        webView.addGestureRecognizer(edge)

        let content = webView.configuration.userContentController
        content.add(self, name: Self.messageName)
        content.addUserScript(WKUserScript(source: Self.pageScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #if targetEnvironment(simulator)
        // 模拟器命令行点不了屏幕，截图流程（.github/workflows/ios.yml）靠它走到各个画面；真机包里没有这段
        if let script = ProcessInfo.processInfo.environment["INKSTONE_DEMO_SCRIPT"] {
            content.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            Self.allowSoftwareKeyboard()
        }
        #endif
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        applyTheme()
    }

    // 带主屏键的机型在 App 开着时切换深浅色，状态栏文字不会自己跟着变
    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        if traitCollection.userInterfaceStyle != previous?.userInterfaceStyle {
            view.window?.rootViewController?.setNeedsStatusBarAppearanceUpdate()
        }
    }

    #if targetEnvironment(simulator)
    // 只用命令行开的模拟器总当自己接着硬件键盘，软键盘一弹就收；系统没有公开开关，Appium 也是调的这个
    private static func allowSoftwareKeyboard() {
        let shared = NSSelectorFromString("sharedInstance")
        let minimize = NSSelectorFromString("setAutomaticMinimizationEnabled:")
        guard let keyboard = NSClassFromString("UIKeyboardImpl") as? NSObject.Type, keyboard.responds(to: shared),
              let instance = keyboard.perform(shared)?.takeUnretainedValue() as? NSObject, instance.responds(to: minimize) else {
            print("没有软键盘开关")
            return
        }
        // 参数是 BOOL，传空指针就是 NO
        _ = instance.perform(minimize, with: nil)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if ProcessInfo.processInfo.environment["INKSTONE_DEMO_LANDSCAPE"] != nil {
            view.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight))
        }
    }
    #endif

    // 盖在窗口上：状态栏文字、系统菜单、网页的 prefers-color-scheme 一起跟着变
    private func applyTheme() {
        let style: UIUserInterfaceStyle
        switch UserDefaults.standard.string(forKey: Self.themeKey) {
        case "light": style = .light
        case "dark", "oled": style = .dark
        default: style = .unspecified
        }
        view.window?.overrideUserInterfaceStyle = style
    }

    // 首页没有压历史记录，history.back() 什么也不做，不用另外判断
    @objc private func edgePanned(_ pan: UIScreenEdgePanGestureRecognizer) {
        guard pan.state == .ended else { return }
        let moved = pan.translation(in: view).x
        guard moved > 80 || pan.velocity(in: view).x > 400 else { return }
        webView?.evaluateJavaScript("history.back()", completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        // 产物预览是 iframe，也能摸到这个入口，只认主页面
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: String] else { return }
        if let theme = body["theme"] {
            UserDefaults.standard.set(theme, forKey: Self.themeKey)
            applyTheme()
        }
        switch body["haptic"] {
        case "light": UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case "notice": UINotificationFeedbackGenerator().notificationOccurred(.warning)
        default: break
        }
    }
}
