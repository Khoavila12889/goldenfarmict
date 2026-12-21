package com.goldenfarm.ict;

import android.app.ActivityManager;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.PowerManager;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;

import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

/**
 * Đánh thức cuộc gọi đến khi máy ngủ/khoá màn hình.
 * FCM data-only HIGH -> fullScreenIntent + chuông/rung LẶP tới khi nghe,
 * từ chối, call_cancel từ server hoặc hết 45 giây. Trước đây notification
 * chỉ kêu một lượt ngắn, máy trong túi/ngủ sâu user không nghe.
 */
public class IncomingCallMessagingService extends FirebaseMessagingService {

    public static final String CALL_CHANNEL_ID = "gf_calls_v3";
    private static final int CALL_NOTIFICATION_ID = 42017;
    private static MediaPlayer activePlayer;
    private static Vibrator activeVibrator;
    private static final Handler handler = new Handler(Looper.getMainLooper());
    private static Runnable stopRunnable;
    private static String activeCallId = "";

    public static synchronized void stopRinging(Context ctx) {
        if (stopRunnable != null) { handler.removeCallbacks(stopRunnable); stopRunnable = null; }
        try { if (activePlayer != null) { activePlayer.stop(); activePlayer.release(); } } catch (Exception ignored) {}
        activePlayer = null;
        try { if (activeVibrator != null) activeVibrator.cancel(); } catch (Exception ignored) {}
        activeVibrator = null;
        activeCallId = "";
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(CALL_NOTIFICATION_ID);
        } catch (Exception ignored) {}
        IncomingCallActivity.dismissIfShowing(null);
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        Map<String, String> data = remoteMessage.getData();
        if (data != null && "call_cancel".equals(data.get("type"))) {
            if (activeCallId.isEmpty() || activeCallId.equals(data.get("call_id"))) stopRinging(this);
            return;
        }
        if (data != null && "incoming_call".equals(data.get("type"))) {
            String callId = data.getOrDefault("call_id", "");
            // Lượt nhắc 8/16/25/35s của CÙNG cuộc gọi: không dựng lại
            // notification/màn hình (heads-up bật lại mỗi lượt = lag + hai
            // giao diện, phản ánh 19/12 18:46). Chuông native đã lặp sẵn.
            synchronized (IncomingCallMessagingService.class) {
                if (!callId.isEmpty() && callId.equals(activeCallId)) {
                    sendAck(data, "shown", "repeat=1");
                    return;
                }
            }
            sendAck(data, "received", "");
            // Chỉ giao cho modal web khi app đang tiền cảnh VÀ màn hình sáng
            // VÀ không khoá. Máy tắt/khoá (kể cả process còn importance
            // foreground) phải hiện màn hình gọi native ngay trên khoá máy.
            if (isAppForeground() && isScreenInteractive() && !isKeyguardLocked()) {
                // Android APK: native là nguồn chuông DUY NHẤT (kể cả app
                // đang mở), web không phát thêm chuông đến.
                startRinging(callId);
                PushNotificationsPlugin.sendRemoteMessage(remoteMessage);
                return;
            }
            showIncomingCallNotification(data);
            return;
        }
        PushNotificationsPlugin.sendRemoteMessage(remoteMessage);
    }

    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        PushNotificationsPlugin.onNewToken(token);
    }

    private boolean isAppForeground() {
        try {
            ActivityManager am = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
            if (am == null) return false;
            List<ActivityManager.RunningAppProcessInfo> processes = am.getRunningAppProcesses();
            if (processes == null) return false;
            for (ActivityManager.RunningAppProcessInfo p : processes) {
                if (p.processName != null && p.processName.equals(getPackageName())
                        && p.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND) {
                    return true;
                }
            }
        } catch (Exception ignored) { }
        return false;
    }

    private boolean isScreenInteractive() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isInteractive();
        } catch (Exception ignored) { return false; }
    }

    private boolean isKeyguardLocked() {
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isKeyguardLocked();
        } catch (Exception ignored) { return false; }
    }

    private boolean canUseFullScreenIntent(NotificationManager nm) {
        if (Build.VERSION.SDK_INT < 34) return true;
        try { return nm != null && nm.canUseFullScreenIntent(); }
        catch (Exception ignored) { return false; }
    }

    private synchronized void startRinging(String callId) {
        if (callId != null && callId.equals(activeCallId) && activePlayer != null) return;
        stopRinging(this);
        activeCallId = callId == null ? "" : callId;
        try {
            // Chuông riêng GoldenFarm đóng gói trong APK (cùng file
            // /sounds/ringtone-default.mp3 của web), KHÔNG dùng chuông
            // mặc định hệ thống rồi chồng chuông app như trước.
            activePlayer = new MediaPlayer();
            activePlayer.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            try (AssetFileDescriptor afd = getResources().openRawResourceFd(
                    R.raw.goldenfarm_call_ringtone)) {
                activePlayer.setDataSource(afd.getFileDescriptor(),
                    afd.getStartOffset(), afd.getLength());
            }
            activePlayer.setLooping(true);
            activePlayer.prepare();
            activePlayer.start();
        } catch (Exception ignored) {
            try { if (activePlayer != null) activePlayer.release(); } catch (Exception ignored2) {}
            activePlayer = null;
        }
        try {
            activeVibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (activeVibrator != null && activeVibrator.hasVibrator()) {
                long[] pattern = {0, 700, 400, 700, 400, 700, 1000};
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    activeVibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                } else {
                    activeVibrator.vibrate(pattern, 0);
                }
            }
        } catch (Exception ignored) {}
        stopRunnable = () -> stopRinging(this);
        handler.postDelayed(stopRunnable, 45_000);
    }

    private void showIncomingCallNotification(Map<String, String> data) {
        String title = data.getOrDefault("title", "Cuộc gọi đến");
        String body = data.getOrDefault("body", "Bấm để nghe máy");
        String url = data.getOrDefault("url", "/chat?incoming_call=1");
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        ensureCallChannel(nm);
        startRinging(data.get("call_id"));
        // MỘT giao diện duy nhất: thử mở thẳng màn hình gọi native ngay cả
        // khi máy đang mở khoá (heads-up notification là giao diện thứ nhất,
        // bấm vào lại ra native là giao diện thứ hai — sai logic 18:46).
        // Mở được thì hoãn notification 700ms rồi bỏ nếu màn hình đã hiện;
        // không mở được (BAL/OEM chặn) mới hiện heads-up dự phòng, và nút
        // Nghe trên heads-up vào THẲNG đàm thoại web, không qua native nữa.
        boolean direct = false;
        if (isScreenInteractive() && !isKeyguardLocked()) {
            try { startActivity(callActivityIntent(data, url, null)); direct = true; }
            catch (Exception ignored) { direct = false; }
        }
        final boolean directTried = direct;
        Runnable postNotification = () -> {
            if (IncomingCallActivity.isShowing(data.getOrDefault("call_id", ""))) {
                sendAck(data, "shown", "direct=1 locked=" + (isKeyguardLocked() ? "1" : "0"));
                return;
            }
            postCallNotification(data, title, body, url, directTried);
        };
        if (direct) handler.postDelayed(postNotification, 700);
        else postNotification.run();
    }

    private void postCallNotification(Map<String, String> data, String title,
                                      String body, String url, boolean directTried) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        ensureCallChannel(nm);
        Intent intent = callActivityIntent(data, url, null);
        PendingIntent fullScreen = PendingIntent.getActivity(
            this, CALL_NOTIFICATION_ID, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        // Bấm thân notification -> màn hình gọi web (cùng giao diện đàm thoại);
        // Nghe -> thẳng đàm thoại auto_answer; Từ chối -> receiver, không UI.
        PendingIntent contentPi = PendingIntent.getActivity(
            this, CALL_NOTIFICATION_ID + 3, mainActivityIntent(url, false),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent answerPi = PendingIntent.getActivity(
            this, CALL_NOTIFICATION_ID + 1, mainActivityIntent(url, true),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent rejectIntent = new Intent(this, CallRejectReceiver.class);
        rejectIntent.putExtra("gf_call_id", data.getOrDefault("call_id", ""));
        rejectIntent.putExtra("gf_ack_token", data.getOrDefault("ack_token", ""));
        PendingIntent rejectPi = PendingIntent.getBroadcast(
            this, CALL_NOTIFICATION_ID + 2, rejectIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new NotificationCompat.Builder(this, CALL_CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setDefaults(0)
            .setSound(null)
            .setVibrate(null)
            .setTimeoutAfter(45_000)
            .setFullScreenIntent(fullScreen, true)
            .setContentIntent(contentPi)
            .addAction(0, "Từ chối", rejectPi)
            .addAction(0, "Nghe", answerPi)
            .build();
        boolean fsi = canUseFullScreenIntent(nm);
        try { nm.notify(CALL_NOTIFICATION_ID, notification); } catch (SecurityException ignored) {}
        sendAck(data, "shown", "direct=" + (directTried ? "1" : "0")
            + " fsi=" + (fsi ? "1" : "0")
            + " locked=" + (isKeyguardLocked() ? "1" : "0")
            + " interactive=" + (isScreenInteractive() ? "1" : "0"));
    }

    private Intent mainActivityIntent(String url, boolean autoAnswer) {
        String target = url;
        if (autoAnswer) target += (target.contains("?") ? "&" : "?") + "auto_answer=1";
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
            | Intent.FLAG_ACTIVITY_CLEAR_TOP
            | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.putExtra("gf_url", target);
        intent.putExtra("gf_incoming_call", true);
        return intent;
    }

    public static void sendCallAck(String callId, String token, String stage) {
        if (callId == null || callId.isEmpty() || token == null || token.isEmpty()) return;
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                JSONObject body = new JSONObject();
                body.put("call_id", callId); body.put("ack_token", token);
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

    private Intent callActivityIntent(Map<String, String> data, String url, String action) {
        Intent intent = new Intent(this, IncomingCallActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
            | Intent.FLAG_ACTIVITY_CLEAR_TOP
            | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.putExtra("gf_url", url);
        intent.putExtra("gf_call_id", data.getOrDefault("call_id", ""));
        intent.putExtra("gf_ack_token", data.getOrDefault("ack_token", ""));
        intent.putExtra("gf_caller_name", data.getOrDefault("caller_name", ""));
        intent.putExtra("gf_call_type", data.getOrDefault("call_type", "audio"));
        if (action != null) intent.putExtra("gf_action", action);
        return intent;
    }

    private void sendAck(Map<String, String> data, String stage, String detail) {
        String callId = data.get("call_id");
        String token = data.get("ack_token");
        if (callId == null || token == null || token.isEmpty()) return;
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                JSONObject body = new JSONObject();
                body.put("call_id", callId); body.put("ack_token", token);
                body.put("stage", stage); body.put("platform", "android-apk");
                body.put("detail", detail == null ? "" : detail);
                conn = (HttpURLConnection) new URL("https://noibo.canhdongvang.vn/api/chat/call-ack").openConnection();
                conn.setRequestMethod("POST"); conn.setConnectTimeout(5000); conn.setReadTimeout(5000);
                conn.setRequestProperty("Content-Type", "application/json"); conn.setDoOutput(true);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }
                conn.getResponseCode();
            } catch (Exception ignored) {
            } finally { if (conn != null) conn.disconnect(); }
        }).start();
    }

    private void ensureCallChannel(NotificationManager nm) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        // Xoá kênh cũ từng mang sound mặc định; kênh v3 hoàn toàn im lặng,
        // chỉ MediaPlayer chuông GoldenFarm phát tiếng/rung lặp.
        try { nm.deleteNotificationChannel("gf_calls"); } catch (Exception ignored) {}
        try { nm.deleteNotificationChannel("gf_calls_v2"); } catch (Exception ignored) {}
        if (nm.getNotificationChannel(CALL_CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
            CALL_CHANNEL_ID, "Cuộc gọi GoldenFarm", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Cuộc gọi thoại/video đến trong GoldenFarm");
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        channel.enableVibration(false);
        channel.setVibrationPattern(null);
        // Notification chỉ hiện hình, không tự kêu/rung: một nguồn duy nhất
        // là MediaPlayer phát chuông riêng GoldenFarm ở startRinging().
        channel.setSound(null, null);
        nm.createNotificationChannel(channel);
    }
}
