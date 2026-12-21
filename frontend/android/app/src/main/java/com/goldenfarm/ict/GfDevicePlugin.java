package com.goldenfarm.ict;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Cầu nối thiết bị chuẩn GoldenFarmICT: OTA sau này đọc trạng thái quyền và
 * mở đúng trang Cài đặt hệ thống qua đây, không phải build lại APK.
 *
 * getPermissionStates(): camera/micro/Bluetooth/thông báo/vị trí/thư viện
 * ảnh-video-audio/full-screen/pin tối ưu — true/false theo quyền thật.
 * openSettings({target}): app | notifications | battery | autostart |
 * fullScreen | location. autostart thử trang MIUI/HyperOS trước, không có
 * thì rơi về trang thông tin ứng dụng.
 */
@CapacitorPlugin(name = "GfDevice")
public class GfDevicePlugin extends Plugin {

    private boolean granted(String permission) {
        return ContextCompat.checkSelfPermission(getContext(), permission)
            == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void getPermissionStates(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("camera", granted(Manifest.permission.CAMERA));
        ret.put("microphone", granted(Manifest.permission.RECORD_AUDIO));
        ret.put("locationFine", granted(Manifest.permission.ACCESS_FINE_LOCATION));
        ret.put("locationCoarse", granted(Manifest.permission.ACCESS_COARSE_LOCATION));
        ret.put("notifications", Build.VERSION.SDK_INT < 33
            || granted(Manifest.permission.POST_NOTIFICATIONS));
        ret.put("bluetoothConnect", Build.VERSION.SDK_INT < 31
            || granted(Manifest.permission.BLUETOOTH_CONNECT));
        ret.put("mediaImages", Build.VERSION.SDK_INT < 33
            || granted(Manifest.permission.READ_MEDIA_IMAGES)
            || (Build.VERSION.SDK_INT >= 34
                && granted("android.permission.READ_MEDIA_VISUAL_USER_SELECTED")));
        ret.put("mediaVideo", Build.VERSION.SDK_INT < 33
            || granted(Manifest.permission.READ_MEDIA_VIDEO)
            || (Build.VERSION.SDK_INT >= 34
                && granted("android.permission.READ_MEDIA_VISUAL_USER_SELECTED")));
        ret.put("mediaAudio", Build.VERSION.SDK_INT < 33
            || granted(Manifest.permission.READ_MEDIA_AUDIO));
        boolean fullScreen = true;
        if (Build.VERSION.SDK_INT >= 34) {
            NotificationManager nm = (NotificationManager)
                getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            fullScreen = nm != null && nm.canUseFullScreenIntent();
        }
        ret.put("fullScreenIntent", fullScreen);
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        ret.put("batteryUnrestricted", pm != null
            && pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        ret.put("manufacturer", Build.MANUFACTURER);
        ret.put("model", Build.MODEL);
        call.resolve(ret);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        String target = call.getString("target", "app");
        String pkg = getContext().getPackageName();
        try {
            Intent intent;
            switch (target == null ? "app" : target) {
                case "notifications":
                    intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                    intent.putExtra(Settings.EXTRA_APP_PACKAGE, pkg);
                    break;
                case "battery":
                    intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + pkg));
                    break;
                case "fullScreen":
                    if (Build.VERSION.SDK_INT >= 34) {
                        intent = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT);
                        intent.setData(Uri.parse("package:" + pkg));
                    } else {
                        intent = appDetailsIntent(pkg);
                    }
                    break;
                case "autostart":
                    intent = miuiAutostartIntent();
                    if (intent == null) intent = appDetailsIntent(pkg);
                    break;
                case "location":
                    intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
                    break;
                default:
                    intent = appDetailsIntent(pkg);
                    break;
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            // Trang đích không tồn tại trên ROM này: rơi về thông tin ứng dụng.
            try {
                Intent fallback = appDetailsIntent(pkg);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(fallback);
                call.resolve();
            } catch (Exception e2) {
                call.reject("Không mở được Cài đặt: " + e2.getMessage());
            }
        }
    }

    private Intent appDetailsIntent(String pkg) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.parse("package:" + pkg));
        return intent;
    }

    private Intent miuiAutostartIntent() {
        String[][] candidates = {
            { "com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity" },
            { "com.miui.securitycenter", "com.miui.permcenter.permissions.PermissionsEditorActivity" },
        };
        for (String[] c : candidates) {
            Intent intent = new Intent();
            intent.setClassName(c[0], c[1]);
            intent.putExtra("extra_pkgname", getContext().getPackageName());
            if (getContext().getPackageManager()
                    .resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY) != null) {
                return intent;
            }
        }
        return null;
    }
}
