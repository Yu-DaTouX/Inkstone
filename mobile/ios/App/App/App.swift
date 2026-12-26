import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            ZStack {
                // 键盘弹起后网页只占键盘上方，键盘圆角后面和缩放途中露出的是这层
                Color("LaunchBackground")
                    .ignoresSafeArea()
                // 只忽略刘海和手势条，不忽略键盘：网页高度跟着键盘缩，输入框不会被盖住，整页也不会被顶走
                CapacitorView()
                    .ignoresSafeArea(.container)
                    .onOpenURL { url in
                        SceneDelegateProxy.shared.handle(openURL: url)
                    }
                    .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                        SceneDelegateProxy.shared.handle(userActivity: activity)
                    }
            }
        }
    }
}
