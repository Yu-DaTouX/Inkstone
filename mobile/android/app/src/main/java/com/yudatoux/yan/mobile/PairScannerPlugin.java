package com.yudatoux.yan.mobile;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.zxing.client.android.Intents;
import com.journeyapps.barcodescanner.ScanOptions;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "InkstonePairScanner")
public class PairScannerPlugin extends Plugin {
    private final AtomicBoolean scanning = new AtomicBoolean();

    @PluginMethod
    public void scan(PluginCall call) {
        if (!getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
            call.reject("Camera unavailable", "NO_CAMERA");
            return;
        }
        if (!scanning.compareAndSet(false, true)) {
            call.reject("Scanner already open", "BUSY");
            return;
        }
        try {
            ScanOptions options = new ScanOptions()
                .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                .setPrompt("请对准电脑上砚的配对二维码")
                .setOrientationLocked(false)
                .setBeepEnabled(false)
                .setBarcodeImageEnabled(false)
                .addExtra(Intents.Scan.SHOW_MISSING_CAMERA_PERMISSION_DIALOG, false);
            startActivityForResult(call, options.createScanIntent(getContext()), "scanResult");
        } catch (RuntimeException error) {
            scanning.set(false);
            call.reject("Cannot start scanner", "UNAVAILABLE");
        }
    }

    @ActivityCallback
    private void scanResult(PluginCall call, ActivityResult result) {
        scanning.set(false);
        if (call == null) return;
        Intent data = result.getData();
        if (data != null && data.getBooleanExtra(Intents.Scan.MISSING_CAMERA_PERMISSION, false)) {
            call.reject("Camera permission denied", "PERMISSION_DENIED");
            return;
        }
        JSObject response = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && data != null) {
            // 配对链接含一次性凭据，只交给本地配对页校验，不发起浏览器跳转。
            response.put("text", data.getStringExtra(Intents.Scan.RESULT));
        }
        call.resolve(response);
    }
}
