package com.goldenfarm.ict;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;

/**
 * Foreground service giữ cuộc gọi Chat sống khi app xuống nền/khoá màn hình.
 * Khai báo type microphone|camera|phoneCall trong Manifest; lúc start chỉ
 * xin type tương ứng quyền đã cấp (gọi thoại không có CAMERA thì không xin
 * type camera, tránh SecurityException Android 14+).
 */
public class CallForegroundService extends Service {

    public static final String EXTRA_TYPES = "gf_fgs_types";
    private static final String CHANNEL_ID = "gf_call_ongoing";
    private static final int NOTIFICATION_ID = 42018;

    public static void start(Context context, int types) {
        try {
            Intent intent = new Intent(context, CallForegroundService.class);
            intent.putExtra(EXTRA_TYPES, types);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Exception ignored) {
            // FGS là lớp giữ sống; lỗi start không được làm rớt cuộc gọi.
        }
    }

    public static void stop(Context context) {
        try {
            context.stopService(new Intent(context, CallForegroundService.class));
        } catch (Exception ignored) { }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureChannel();
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
            | Intent.FLAG_ACTIVITY_CLEAR_TOP
            | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        open.putExtra("gf_url", "/chat");
        PendingIntent content = PendingIntent.getActivity(
            this, NOTIFICATION_ID, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("GoldenFarm")
            .setContentText("Đang trong cuộc gọi")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .setContentIntent(content)
            .build();
        int types = intent != null ? intent.getIntExtra(EXTRA_TYPES, 0) : 0;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && types != 0) {
                startForeground(NOTIFICATION_ID, notification, types);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception e) {
            // Type không khớp quyền đã cấp: thử lại không type, vẫn giữ sống.
            try {
                startForeground(NOTIFICATION_ID, notification);
            } catch (Exception ignored) {
                stopSelf();
            }
        }
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null || nm.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID, "Cuộc gọi đang diễn ra", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Giữ cuộc gọi GoldenFarm khi app ở nền");
        nm.createNotificationChannel(channel);
    }

    /** Type mask theo quyền thật đã cấp. */
    public static int typesFor(boolean micGranted, boolean cameraGranted) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return 0;
        int types = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL;
        if (micGranted) types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
        if (cameraGranted) types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
        return types;
    }
}
