package com.yudatoux.yan.mobile;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PairScannerPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // Capacitor 核心不处理返回键（那是 @capacitor/app 插件的事，这里没装），不接的话返回键一律直接退出 App。
        // 网页版在抽屉、右栏打开时会往历史栈压一项，这里让返回键先走 WebView 的后退，退无可退再交还系统。
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView web = getBridge() != null ? getBridge().getWebView() : null;
                if (web != null && web.canGoBack()) {
                    web.goBack();
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
            }
        });
    }
}
