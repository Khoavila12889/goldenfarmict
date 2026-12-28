package com.goldenfarm.ict;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.animation.ObjectAnimator;
import android.animation.PropertyValuesHolder;
import android.view.animation.DecelerateInterpolator;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Màn hình cuộc gọi đến NATIVE nhẹ: fullScreenIntent mở thẳng activity này
 * trên màn hình khoá, hiện Nghe/Từ chối ngay (<1s) thay vì chờ WebView
 * Capacitor nạp SPA rồi mới vào /chat (chuông kêu trước, màn hình đến sau,
 * user phải tự mở app mới thấy — phản ánh 19/12 18:25).
 * Nghe -> mở MainActivity vào /chat auto_answer=1 (không bấm hai lần).
 * Từ chối -> báo server qua ack_token, người gọi thấy từ chối ngay.
 */
public class IncomingCallActivity extends Activity {

    private static WeakReference<IncomingCallActivity> current;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private String callId = "";
    private String ackToken = "";
    private String callUrl = "/chat?incoming_call=1";
    private boolean handled = false;
    private boolean suppressRelease = false;
    private TextView subView;
    private Button answerBtn;
    private Button rejectBtn;

    public static boolean isShowing(String forCallId) {
        IncomingCallActivity a = current != null ? current.get() : null;
        return a != null && !a.isFinishing() && !a.handled
            && (forCallId == null || forCallId.isEmpty() || forCallId.equals(a.callId));
    }

    public static void dismissIfShowing(String forCallId) {
        IncomingCallActivity a = current != null ? current.get() : null;
        if (a != null && !a.handled && (forCallId == null || forCallId.isEmpty() || forCallId.equals(a.callId))) {
            a.suppressRelease = true; // server huỷ gọi: không nhả claim cho web
            a.runOnUiThread(() -> { if (!a.isFinishing()) a.finish(); });
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        current = new WeakReference<>(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        bindIntent(getIntent());
        if (handleAction(getIntent())) return;
        buildUi(getIntent());
        // Hết 45s đổ chuông: tự đóng, không treo màn hình khoá.
        handler.postDelayed(() -> { if (!handled && !isFinishing()) finish(); }, 45_000);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        bindIntent(intent);
        if (handleAction(intent)) return;
        buildUi(intent);
    }

    @Override
    public void onBackPressed() {
        // Vuốt/Back bỏ màn native mà chưa nghe: nhả claim, web hiện modal
        // duy nhất thay thế, chuông native tắt để không hai nguồn.
        if (!handled) {
            handled = true;
            IncomingCallMessagingService.stopRinging(this);
            sendAckStage("native_released");
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        // Hết 45s/tự đóng chưa nghe: nhả claim cho web (server còn pending
        // mới broadcast; đã huỷ thì ack bị từ chối, không chớp modal).
        if (!handled && !suppressRelease) sendAckStage("native_released");
        handler.removeCallbacksAndMessages(null);
        if (current != null && current.get() == this) current = null;
        super.onDestroy();
    }

    private void bindIntent(Intent intent) {
        if (intent == null) return;
        callId = str(intent.getStringExtra("gf_call_id"));
        ackToken = str(intent.getStringExtra("gf_ack_token"));
        String url = intent.getStringExtra("gf_url");
        if (url != null && url.startsWith("/")) callUrl = url;
    }

    private boolean handleAction(Intent intent) {
        String action = intent != null ? intent.getStringExtra("gf_action") : null;
        if ("answer".equals(action)) { answer(); return true; }
        if ("reject".equals(action)) { reject(); return true; }
        return false;
    }

    private void buildUi(Intent intent) {
        String caller = str(intent != null ? intent.getStringExtra("gf_caller_name") : null);
        if (caller.isEmpty()) caller = "GoldenFarm";
        boolean video = "video".equals(intent != null ? intent.getStringExtra("gf_call_type") : null);

        // Giao diện cũ đẹp (web 1.0.168/1.0.169): gradient xanh đậm,
        // avatar sáng, vòng pulse, badge gọi đến, nút tròn Nghe/Từ chối.
        // Bản native trước nền phẳng xanh chói + icon điện thoại emoji đỏ.
        getWindow().setStatusBarColor(Color.parseColor("#0a5b35"));
        getWindow().setNavigationBarColor(Color.parseColor("#052e1e"));

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        GradientDrawable bg = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            new int[]{Color.parseColor("#0a5b35"), Color.parseColor("#07402a"), Color.parseColor("#052e1e")});
        root.setBackground(bg);
        root.setPadding(dp(28), dp(64), dp(28), dp(40));

        TextView brand = text("GOLDEN FARM", 14, Color.parseColor("#bfe8cf"), true);
        brand.setGravity(Gravity.CENTER);
        brand.setLetterSpacing(0.18f);
        root.addView(brand);

        // Avatar + 3 vòng pulse như giao diện web cũ.
        FrameLayout avatarWrap = new FrameLayout(this);
        avatarWrap.setClipChildren(false);
        avatarWrap.setClipToPadding(false);
        for (int i = 0; i < 3; i++) {
            View ring = new View(this);
            GradientDrawable ringBg = new GradientDrawable();
            ringBg.setShape(GradientDrawable.OVAL);
            ringBg.setColor(Color.TRANSPARENT);
            ringBg.setStroke(dp(2), Color.argb(190, 126, 217, 87));
            ring.setBackground(ringBg);
            FrameLayout.LayoutParams ringLp = new FrameLayout.LayoutParams(dp(140), dp(140), Gravity.CENTER);
            avatarWrap.addView(ring, ringLp);
            pulse(ring, i * 700L);
        }
        TextView avatar = text(initial(caller), 58, Color.parseColor("#0a5b35"), true);
        avatar.setGravity(Gravity.CENTER);
        GradientDrawable circle = new GradientDrawable(
            GradientDrawable.Orientation.TL_BR,
            new int[]{Color.parseColor("#e8f7ee"), Color.parseColor("#bfe8d2")});
        circle.setShape(GradientDrawable.OVAL);
        circle.setStroke(dp(3), Color.argb(165, 255, 255, 255));
        avatar.setBackground(circle);
        avatar.setElevation(dp(10));
        avatarWrap.addView(avatar, new FrameLayout.LayoutParams(dp(140), dp(140), Gravity.CENTER));

        TextView badge = text(video ? "▶" : "☎\uFE0E", 22, Color.WHITE, true);
        badge.setGravity(Gravity.CENTER);
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setShape(GradientDrawable.OVAL);
        badgeBg.setColor(Color.parseColor("#16a34a"));
        badgeBg.setStroke(dp(3), Color.parseColor("#07402a"));
        badge.setBackground(badgeBg);
        badge.setElevation(dp(6));
        FrameLayout.LayoutParams badgeLp = new FrameLayout.LayoutParams(dp(46), dp(46), Gravity.BOTTOM | Gravity.END);
        avatarWrap.addView(badge, badgeLp);

        LinearLayout.LayoutParams avLp = new LinearLayout.LayoutParams(dp(156), dp(156));
        avLp.topMargin = dp(54);
        root.addView(avatarWrap, avLp);

        TextView name = text(caller, 32, Color.WHITE, true);
        name.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams nameLp = wrap();
        nameLp.topMargin = dp(26);
        root.addView(name, nameLp);

        TextView sub = text(video ? "Cuộc gọi video đến" : "Cuộc gọi thoại đến",
            18, Color.argb(210, 255, 255, 255), false);
        subView = sub;
        sub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = wrap();
        subLp.topMargin = dp(8);
        root.addView(sub, subLp);

        View spacer = new View(this);
        root.addView(spacer, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        row.setClipChildren(false);
        row.setClipToPadding(false);

        Button reject = pill("☎\uFE0E", "#dc2626");
        reject.setRotation(135f); // ống nghe úp xuống = từ chối, icon trắng
        reject.setContentDescription("Từ chối cuộc gọi");
        Button answer = pill("☎\uFE0E", "#16a34a");
        answer.setContentDescription("Nghe máy");
        rejectBtn = reject; answerBtn = answer;
        reject.setOnClickListener(v -> reject());
        answer.setOnClickListener(v -> answer());

        LinearLayout rejectCol = callColumn(reject, "Từ chối");
        LinearLayout answerCol = callColumn(answer, "Nghe");
        // Vòng pulse quanh nút Nghe như giao diện cũ.
        FrameLayout answerWrap = new FrameLayout(this);
        answerWrap.setClipChildren(false);
        answerWrap.setClipToPadding(false);
        View answerRing = new View(this);
        GradientDrawable answerRingBg = new GradientDrawable();
        answerRingBg.setShape(GradientDrawable.OVAL);
        answerRingBg.setColor(Color.TRANSPARENT);
        answerRingBg.setStroke(dp(2), Color.argb(220, 74, 222, 128));
        answerRing.setBackground(answerRingBg);
        answerWrap.addView(answerRing, new FrameLayout.LayoutParams(dp(80), dp(80), Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        pulse(answerRing, 0L);
        answerWrap.addView(answerCol, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL));

        LinearLayout.LayoutParams rejectLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rejectLp.rightMargin = dp(72);
        row.addView(rejectCol, rejectLp);
        row.addView(answerWrap);
        root.addView(row);
        setContentView(root);
    }

    private LinearLayout callColumn(Button button, String label) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        col.addView(button, new LinearLayout.LayoutParams(dp(80), dp(80)));
        TextView tv = text(label, 16, Color.argb(235, 255, 255, 255), true);
        tv.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lp = wrap();
        lp.topMargin = dp(10);
        col.addView(tv, lp);
        return col;
    }

    private void pulse(View view, long delayMs) {
        ObjectAnimator anim = ObjectAnimator.ofPropertyValuesHolder(view,
            PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.85f),
            PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.85f),
            PropertyValuesHolder.ofFloat(View.ALPHA, 0.85f, 0f));
        anim.setDuration(2100);
        anim.setStartDelay(delayMs);
        anim.setRepeatCount(ObjectAnimator.INFINITE);
        anim.setInterpolator(new DecelerateInterpolator());
        anim.start();
    }

    private void answer() {
        if (handled) return;
        handled = true;
        // Cùng một giao diện: đổi trạng thái ngay tại màn hình này, mở
        // MainActivity (showWhenLocked) phía sau và chỉ đóng native khi
        // web đã có thời gian nạp — không màn hình mở khoá, không bấm hai lần.
        if (subView != null) subView.setText("Đang kết nối…");
        if (answerBtn != null) answerBtn.setEnabled(false);
        if (rejectBtn != null) rejectBtn.setEnabled(false);
        IncomingCallMessagingService.stopRinging(this);
        String url = callUrl + (callUrl.contains("?") ? "&" : "?") + "auto_answer=1";
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
            | Intent.FLAG_ACTIVITY_CLEAR_TOP
            | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.putExtra("gf_url", url);
        intent.putExtra("gf_incoming_call", true);
        startActivity(intent);
        handler.postDelayed(() -> { if (!isFinishing()) finish(); }, 450);
    }

    private void reject() {
        if (handled) return;
        handled = true;
        IncomingCallMessagingService.stopRinging(this);
        sendAckStage("rejected");
        finish();
    }

    private void sendAckStage(String stage) {
        if (callId.isEmpty() || ackToken.isEmpty()) return;
        final String cid = callId, token = ackToken;
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                JSONObject body = new JSONObject();
                body.put("call_id", cid); body.put("ack_token", token);
                body.put("stage", stage); body.put("platform", "android-apk");
                conn = (HttpURLConnection) new URL(
                    "https://noibo.canhdongvang.vn/api/chat/call-ack").openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(5000); conn.setReadTimeout(5000);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setDoOutput(true);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }
                conn.getResponseCode();
            } catch (Exception ignored) {
            } finally { if (conn != null) conn.disconnect(); }
        }).start();
    }

    private Button pill(String label, String color) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextSize(30);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextColor(Color.WHITE);
        b.setAllCaps(false);
        b.setPadding(0, 0, 0, 0);
        b.setElevation(dp(8));
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.RECTANGLE);
        bg.setCornerRadius(dp(40));
        bg.setColor(Color.parseColor(color));
        b.setBackground(bg);
        return b;
    }

    private TextView text(String s, int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private LinearLayout.LayoutParams wrap() {
        return new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private static String str(String s) { return s == null ? "" : s; }

    private static String initial(String name) {
        String t = name.trim();
        return t.isEmpty() ? "G" : t.substring(0, 1).toUpperCase();
    }
}
