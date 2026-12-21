package com.goldenfarm.ict;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import android.view.WindowManager;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.List;

/**
 * Module âm thanh cuộc gọi dùng chung cho GoldenFarmICT (WebRTC trong WebView).
 *
 * <p>Chuẩn dùng từ JS (xem {@code src/components/callMedia.js} và
 * {@code docs/CALL_AUDIO.md}):</p>
 * <ul>
 *   <li>{@code setCallAudio({on:true, route:"auto"})}: vào cuộc gọi.
 *       "auto" ưu tiên tai nghe Bluetooth (SCO/BLE headset) nếu đang kết nối,
 *       không có thì loa ngoài.</li>
 *   <li>{@code route:"bluetooth"|"speaker"|"earpiece"}: người dùng chọn tay
 *       bằng nút Loa; trạng thái trả về {@code route} là đường THẬT đang dùng
 *       (Bluetooth mất kết nối giữa cuộc gọi tự về loa ngoài và bắn sự kiện
 *       {@code routeChanged} cho JS cập nhật nhãn nút).</li>
 *   <li>{@code setCallAudio({on:false})}: kết thúc, trả MODE_NORMAL, tắt SCO.</li>
 * </ul>
 *
 * <p>Vì sao cần native: WebView không tự mở Bluetooth SCO cho WebRTC;
 * MODE_IN_COMMUNICATION + setCommunicationDevice (Android 12+) /
 * startBluetoothSco (Android cũ) mới đưa cả mic lẫn loa qua tai nghe.
 * Bản cũ ép TYPE_BUILTIN_SPEAKER nên đeo tai nghe Bluetooth vẫn không có
 * tiếng trong tai nghe. Quyền: MODIFY_AUDIO_SETTINGS (mọi bản) +
 * BLUETOOTH_CONNECT (Android 12+, xin runtime một lần mỗi cuộc gọi).</p>
 */
@CapacitorPlugin(
    name = "CallAudio",
    permissions = {
        @Permission(alias = "bluetooth", strings = { Manifest.permission.BLUETOOTH_CONNECT })
    }
)
public class CallAudioPlugin extends Plugin {

    public static final String ROUTE_AUTO = "auto";
    public static final String ROUTE_BLUETOOTH = "bluetooth";
    public static final String ROUTE_SPEAKER = "speaker";
    public static final String ROUTE_EARPIECE = "earpiece";

    private boolean callActive = false;
    private String requestedRoute = ROUTE_AUTO;
    private String actualRoute = ROUTE_SPEAKER;
    private boolean bluetoothPermissionAsked = false;
    private AudioDeviceCallback deviceCallback;

    private AudioManager audioManager() {
        return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
    }

    @Override
    public void load() {
        // Theo dõi tai nghe Bluetooth cắm/rút giữa cuộc gọi.
        deviceCallback = new AudioDeviceCallback() {
            @Override
            public void onAudioDevicesAdded(AudioDeviceInfo[] addedDevices) {
                onDevicesChanged();
            }

            @Override
            public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
                onDevicesChanged();
            }
        };
        AudioManager am = audioManager();
        if (am != null) {
            am.registerAudioDeviceCallback(deviceCallback, new Handler(Looper.getMainLooper()));
        }
    }

    @Override
    protected void handleOnDestroy() {
        AudioManager am = audioManager();
        if (am != null && deviceCallback != null) {
            try { am.unregisterAudioDeviceCallback(deviceCallback); } catch (Exception ignored) { }
        }
        if (callActive) {
            setKeepScreenOn(false);
            CallForegroundService.stop(getContext());
            stopCallAudio(am);
        }
        super.handleOnDestroy();
    }

    private void onDevicesChanged() {
        if (!callActive) return;
        AudioManager am = audioManager();
        if (am == null) return;
        // Tai nghe xuất hiện khi đang auto/bluetooth -> chuyển qua tai nghe.
        // Tai nghe mất kết nối khi đang dùng -> applyRoute tự về loa ngoài.
        if (ROUTE_AUTO.equals(requestedRoute) || ROUTE_BLUETOOTH.equals(requestedRoute)) {
            String before = actualRoute;
            applyRoute(am);
            if (!actualRoute.equals(before)) {
                notifyListeners("routeChanged", stateObject(am));
            }
        }
    }

    @PluginMethod
    public void setCallAudio(PluginCall call) {
        // Vào đàm thoại (connecting/connected) hoặc kết thúc đều tắt chuông
        // native ngay; không để chuông GoldenFarm chồng tiếng đàm thoại.
        IncomingCallMessagingService.stopRinging(getContext());
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        String route = call.getString("route", null);
        if (route == null) {
            // Tương thích ngược bản cũ: speaker=true/false.
            Boolean speaker = call.getBoolean("speaker", null);
            route = speaker == null ? ROUTE_AUTO : (speaker ? ROUTE_SPEAKER : ROUTE_EARPIECE);
        }
        requestedRoute = normalizeRoute(route);
        try {
            AudioManager am = audioManager();
            if (am == null) {
                call.reject("Máy không có AudioManager.");
                return;
            }
            if (!on) {
                setKeepScreenOn(false);
                CallForegroundService.stop(getContext());
                stopCallAudio(am);
                call.resolve(stateObject(am));
                return;
            }
            callActive = true;
            // Cuộc gọi dài không tắt màn hình giữa chừng (Web Wake Lock
            // không chắc chạy trong WebView Xiaomi).
            setKeepScreenOn(true);
            // Foreground service giữ cuộc gọi khi app xuống nền/khoá máy;
            // type theo quyền thật đã cấp (thoại không xin type camera).
            boolean micGranted = androidx.core.content.ContextCompat.checkSelfPermission(
                getContext(), Manifest.permission.RECORD_AUDIO)
                == android.content.pm.PackageManager.PERMISSION_GRANTED;
            boolean camGranted = androidx.core.content.ContextCompat.checkSelfPermission(
                getContext(), Manifest.permission.CAMERA)
                == android.content.pm.PackageManager.PERMISSION_GRANTED;
            CallForegroundService.start(getContext(),
                CallForegroundService.typesFor(micGranted, camGranted));
            am.setMode(AudioManager.MODE_IN_COMMUNICATION);
            // Android 12+: chưa có BLUETOOTH_CONNECT thì setCommunicationDevice
            // với thiết bị Bluetooth bị từ chối. Xin một lần mỗi cuộc gọi,
            // trong lúc chờ vẫn route loa ngoài để không mất tiếng.
            if (needsBluetoothPermission() && !bluetoothPermissionAsked
                    && (ROUTE_AUTO.equals(requestedRoute) || ROUTE_BLUETOOTH.equals(requestedRoute))) {
                bluetoothPermissionAsked = true;
                applyRoute(am);
                requestPermissionForAlias("bluetooth", call, "bluetoothPermissionCallback");
                return;
            }
            applyRoute(am);
            call.resolve(stateObject(am));
        } catch (Exception e) {
            call.reject("Không đặt được chế độ âm thanh cuộc gọi: " + e.getMessage());
        }
    }

    @PermissionCallback
    private void bluetoothPermissionCallback(PluginCall call) {
        AudioManager am = audioManager();
        if (am != null && callActive) {
            am.setMode(AudioManager.MODE_IN_COMMUNICATION);
            applyRoute(am);
            notifyListeners("routeChanged", stateObject(am));
            call.resolve(stateObject(am));
        } else {
            call.resolve(stateObject(am));
        }
    }

    /** Android 14+: quyền hiển thị cuộc gọi toàn màn hình có thể phải cấp tay. */
    @PluginMethod
    public void checkFullScreenIntent(PluginCall call) {
        JSObject ret = new JSObject();
        boolean granted = true;
        if (Build.VERSION.SDK_INT >= 34) {
            NotificationManager nm = (NotificationManager)
                getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            granted = nm != null && nm.canUseFullScreenIntent();
        }
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void openFullScreenIntentSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                Intent intent = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Không mở được cài đặt toàn màn hình: " + e.getMessage());
        }
    }

    @PluginMethod
    public void getCallAudioState(PluginCall call) {
        call.resolve(stateObject(audioManager()));
    }

    private boolean needsBluetoothPermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            && getPermissionState("bluetooth") != PermissionState.GRANTED;
    }

    private String normalizeRoute(String route) {
        if (ROUTE_BLUETOOTH.equals(route) || ROUTE_SPEAKER.equals(route)
                || ROUTE_EARPIECE.equals(route)) {
            return route;
        }
        return ROUTE_AUTO;
    }

    private void setKeepScreenOn(boolean keep) {
        try {
            if (getActivity() == null) return;
            getActivity().runOnUiThread(() -> {
                try {
                    if (keep) {
                        getActivity().getWindow().addFlags(
                            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    } else {
                        getActivity().getWindow().clearFlags(
                            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    }
                } catch (Exception ignored) { }
            });
        } catch (Exception ignored) { }
    }

    private void stopCallAudio(AudioManager am) {
        callActive = false;
        requestedRoute = ROUTE_AUTO;
        bluetoothPermissionAsked = false;
        if (am == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                am.clearCommunicationDevice();
            }
            if (am.isBluetoothScoOn()) {
                am.stopBluetoothSco();
                am.setBluetoothScoOn(false);
            }
            am.setSpeakerphoneOn(false);
            am.setMode(AudioManager.MODE_NORMAL);
        } catch (Exception ignored) { }
        actualRoute = ROUTE_SPEAKER;
    }

    /** Áp đường âm thanh theo requestedRoute; actualRoute là đường thật. */
    private void applyRoute(AudioManager am) {
        String want = requestedRoute;
        if (ROUTE_AUTO.equals(want)) {
            want = bluetoothDevice(am) != null || legacyBluetoothAvailable(am)
                ? ROUTE_BLUETOOTH : ROUTE_SPEAKER;
        }
        if (ROUTE_BLUETOOTH.equals(want) && !routeBluetooth(am)) {
            // Không có tai nghe / chưa được cấp quyền -> loa ngoài, không mất tiếng.
            want = ROUTE_SPEAKER;
        }
        if (ROUTE_SPEAKER.equals(want)) {
            routeSpeaker(am);
        } else if (ROUTE_EARPIECE.equals(want)) {
            routeEarpiece(am);
        }
        actualRoute = want;
    }

    private boolean isBluetoothType(int type) {
        return type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
            || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && (type == AudioDeviceInfo.TYPE_BLE_HEADSET
                    || type == AudioDeviceInfo.TYPE_BLE_SPEAKER));
    }

    private AudioDeviceInfo bluetoothDevice(AudioManager am) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null;
        if (needsBluetoothPermission()) return null;
        List<AudioDeviceInfo> devices = am.getAvailableCommunicationDevices();
        for (AudioDeviceInfo device : devices) {
            if (isBluetoothType(device.getType())) return device;
        }
        return null;
    }

    private boolean legacyBluetoothAvailable(AudioManager am) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return false;
        try {
            if (!am.isBluetoothScoAvailableOffCall()) return false;
            for (AudioDeviceInfo device : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                if (device.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                        || device.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) {
                    return true;
                }
            }
        } catch (Exception ignored) { }
        return false;
    }

    private boolean routeBluetooth(AudioManager am) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                AudioDeviceInfo device = bluetoothDevice(am);
                if (device == null) return false;
                am.setSpeakerphoneOn(false);
                return am.setCommunicationDevice(device);
            }
            if (!legacyBluetoothAvailable(am)) return false;
            am.setSpeakerphoneOn(false);
            am.startBluetoothSco();
            am.setBluetoothScoOn(true);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void stopBluetoothSco(AudioManager am) {
        try {
            if (am.isBluetoothScoOn()) {
                am.stopBluetoothSco();
                am.setBluetoothScoOn(false);
            }
        } catch (Exception ignored) { }
    }

    private void routeSpeaker(AudioManager am) {
        stopBluetoothSco(am);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            for (AudioDeviceInfo device : am.getAvailableCommunicationDevices()) {
                if (device.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                    am.setCommunicationDevice(device);
                    break;
                }
            }
        }
        // Đường cũ vẫn cần cho máy < Android 12 và một số ROM Xiaomi.
        am.setSpeakerphoneOn(true);
    }

    private void routeEarpiece(AudioManager am) {
        stopBluetoothSco(am);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            boolean done = false;
            for (AudioDeviceInfo device : am.getAvailableCommunicationDevices()) {
                if (device.getType() == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) {
                    done = am.setCommunicationDevice(device);
                    break;
                }
            }
            if (!done) am.clearCommunicationDevice();
        }
        am.setSpeakerphoneOn(false);
    }

    private JSObject stateObject(AudioManager am) {
        boolean btAvailable = am != null
            && (bluetoothDevice(am) != null || legacyBluetoothAvailable(am));
        JSObject ret = new JSObject();
        ret.put("on", callActive);
        ret.put("route", callActive ? actualRoute : ROUTE_SPEAKER);
        ret.put("requestedRoute", requestedRoute);
        ret.put("bluetoothAvailable", btAvailable);
        AudioDeviceInfo bt = am != null ? bluetoothDevice(am) : null;
        if (bt != null && bt.getProductName() != null) {
            ret.put("bluetoothName", String.valueOf(bt.getProductName()));
        }
        // Tương thích ngược JS cũ.
        ret.put("speaker", callActive && ROUTE_SPEAKER.equals(actualRoute));
        return ret;
    }
}
