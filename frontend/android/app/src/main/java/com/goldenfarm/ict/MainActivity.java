package com.goldenfarm.ict;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RecentPhotosPlugin.class);
        registerPlugin(CallAudioPlugin.class);
        registerPlugin(ChatCameraPlugin.class);
        registerPlugin(GfDevicePlugin.class);
        registerPlugin(GfApkUpdaterPlugin.class);
        super.onCreate(savedInstanceState);
        // Cuộc gọi đến full-screen: hiện trên màn hình khoá + bật màn hình.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        handleCallIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleCallIntent(intent);
    }

    /** Bấm thông báo/full-screen cuộc gọi: vào thẳng /chat để WS nhận
     *  pending offer và hiện Nghe/Từ chối. */
    private void handleCallIntent(Intent intent) {
        if (intent == null) return;
        String url = intent.getStringExtra("gf_url");
        if (intent.getBooleanExtra("gf_incoming_call", false)
                && url != null && url.contains("auto_answer=1")) {
            // Đã bấm Nghe: tắt chuông. Bấm thân thông báo chỉ mở màn gọi thì
            // giữ nguyên chuông native GoldenFarm chạy liên tục, web không
            // phát lại từ đầu (một nguồn chuông duy nhất).
            IncomingCallMessagingService.stopRinging(this);
        }
        if (url == null || !url.startsWith("/")) return;
        intent.removeExtra("gf_url");
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                // Điều hướng SPA ngay khi WebView sẵn sàng (thử 0/250/600/1200ms,
                // dừng khi thành công) thay vì chờ cố định 1200ms + reload trang.
                String js = "(function(){try{if(window.__gfNavigate){window.__gfNavigate("
                    + org.json.JSONObject.quote(url) + ");return 'ok';}"
                    + "if(document.readyState==='complete'){window.location.assign("
                    + org.json.JSONObject.quote(url) + ");return 'ok';}}catch(e){}return '';})()";
                android.webkit.WebView wv = getBridge().getWebView();
                final boolean[] done = {false};
                for (long delay : new long[]{0, 250, 600, 1200, 2000}) {
                    wv.postDelayed(() -> {
                        if (done[0]) return;
                        wv.evaluateJavascript(js, value -> {
                            if (value != null && value.contains("ok")) done[0] = true;
                        });
                    }, delay);
                }
            }
        } catch (Exception ignored) { }
    }
}
