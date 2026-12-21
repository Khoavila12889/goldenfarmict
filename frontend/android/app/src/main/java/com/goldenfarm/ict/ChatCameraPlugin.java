package com.goldenfarm.ict;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;

import androidx.core.content.FileProvider;
import android.media.ExifInterface;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Chụp ảnh Chat bằng camera hệ thống — đường native chuẩn, thay cho
 * <input capture> của WebView.
 *
 * Vì sao không dùng input capture: WebChromeClient của Capacitor chỉ gắn
 * FLAG_GRANT_* vào intent; camera MIUI/Xiaomi nhiều bản không ghi được vào
 * EXTRA_OUTPUT nếu thiếu ClipData grant + grantUriPermission theo package,
 * mở camera lên là văng ra ngay, chưa kịp chụp. Plugin này:
 *  - xin quyền CAMERA đúng lúc bấm chụp;
 *  - tạo file tạm trong cacheDir/chat-camera, cấp quyền ghi qua ClipData
 *    + grantUriPermission cho mọi app camera resolve được;
 *  - nhận kết quả qua ActivityCallback (Capacitor giữ PluginCall kể cả khi
 *    activity bị hệ thống thu hồi lúc camera đang mở);
 *  - camera nào bỏ qua EXTRA_OUTPUT và trả thumbnail trong extras thì vẫn
 *    lấy được ảnh; RESULT_CANCELED mà file đã có dữ liệu vẫn nhận;
 *  - nén native cạnh dài tối đa 1920, JPEG q82, đúng chiều EXIF, trả base64
 *    để JS gửi thẳng — không nạp ảnh gốc 50MP vào WebView gây OOM/văng app.
 */
@CapacitorPlugin(
    name = "ChatCamera",
    permissions = {
        @Permission(alias = "camera", strings = { Manifest.permission.CAMERA })
    }
)
public class ChatCameraPlugin extends Plugin {

    private static final int MAX_EDGE = 1920;
    private File pendingPhotoFile;
    private Uri pendingPhotoUri;

    @PluginMethod
    public void takePhoto(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraPermissionCallback");
            return;
        }
        launchCamera(call);
    }

    @PermissionCallback
    private void cameraPermissionCallback(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            call.reject("Chưa được cấp quyền camera. Anh/chị bật quyền Camera cho GoldenFarm rồi chụp lại.", "CAMERA_DENIED");
            return;
        }
        launchCamera(call);
    }

    private void launchCamera(PluginCall call) {
        try {
            Activity activity = getActivity();
            if (activity == null) {
                call.reject("App chưa sẵn sàng mở camera.", "NO_ACTIVITY");
                return;
            }
            File dir = new File(getContext().getCacheDir(), "chat-camera");
            if (!dir.exists() && !dir.mkdirs()) {
                call.reject("Không tạo được thư mục ảnh tạm.", "NO_CACHE_DIR");
                return;
            }
            String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
            pendingPhotoFile = File.createTempFile("JPEG_" + stamp + "_", ".jpg", dir);
            pendingPhotoUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                pendingPhotoFile);

            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, pendingPhotoUri);
            // ClipData grant: điều kiện để camera MIUI ghi được EXTRA_OUTPUT.
            intent.setClipData(ClipData.newUri(
                getContext().getContentResolver(), "GoldenFarm chat photo", pendingPhotoUri));
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_READ_URI_PERMISSION);

            List<ResolveInfo> cameras = getContext().getPackageManager()
                .queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY);
            if (cameras == null || cameras.isEmpty()) {
                call.reject("Máy không có ứng dụng camera khả dụng.", "NO_CAMERA_APP");
                cleanupPending();
                return;
            }
            for (ResolveInfo info : cameras) {
                if (info.activityInfo != null && info.activityInfo.packageName != null) {
                    try {
                        getContext().grantUriPermission(
                            info.activityInfo.packageName, pendingPhotoUri,
                            Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                                | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    } catch (Exception ignored) { }
                }
            }
            startActivityForResult(call, intent, "cameraResultCallback");
        } catch (Exception e) {
            cleanupPending();
            call.reject("Không mở được camera: " + e.getMessage(), "CAMERA_LAUNCH_FAILED");
        }
    }

    @ActivityCallback
    private void cameraResultCallback(PluginCall call, androidx.activity.result.ActivityResult result) {
        handleResult(call, result.getResultCode(), result.getData());
    }

    private void handleResult(PluginCall call, int resultCode, Intent data) {
        try {
            Bitmap bitmap = null;
            if (pendingPhotoFile != null && pendingPhotoFile.length() > 0) {
                bitmap = decodeAndRotate(pendingPhotoFile);
            }
            if (bitmap == null && data != null && data.getExtras() != null) {
                Object thumb = data.getExtras().get("data");
                if (thumb instanceof Bitmap) bitmap = (Bitmap) thumb;
            }
            if (bitmap == null) {
                if (resultCode == Activity.RESULT_CANCELED) {
                    JSObject ret = new JSObject();
                    ret.put("cancelled", true);
                    call.resolve(ret);
                } else {
                    call.reject("Camera không trả về ảnh. Anh/chị chụp lại giúp em.", "NO_PHOTO");
                }
                return;
            }
            Bitmap scaled = scaleToMaxEdge(bitmap, MAX_EDGE);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            scaled.compress(Bitmap.CompressFormat.JPEG, 82, out);
            byte[] bytes = out.toByteArray();
            JSObject ret = new JSObject();
            ret.put("cancelled", false);
            ret.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
            ret.put("mimeType", "image/jpeg");
            ret.put("name", "anh-chup-" + System.currentTimeMillis() + ".jpg");
            ret.put("size", bytes.length);
            ret.put("width", scaled.getWidth());
            ret.put("height", scaled.getHeight());
            if (scaled != bitmap) scaled.recycle();
            bitmap.recycle();
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Không xử lý được ảnh vừa chụp: " + e.getMessage(), "PHOTO_PROCESS_FAILED");
        } finally {
            cleanupPending();
        }
    }

    private Bitmap decodeAndRotate(File file) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
        int sample = 1;
        int longEdge = Math.max(bounds.outWidth, bounds.outHeight);
        while (longEdge / (sample * 2) >= MAX_EDGE) sample *= 2;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        Bitmap bitmap = BitmapFactory.decodeFile(file.getAbsolutePath(), opts);
        if (bitmap == null) return null;
        int orientation = ExifInterface.ORIENTATION_NORMAL;
        try (InputStream in = new FileInputStream(file)) {
            orientation = new ExifInterface(in)
                .getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
        } catch (Exception ignored) { }
        Matrix matrix = new Matrix();
        switch (orientation) {
            case ExifInterface.ORIENTATION_ROTATE_90: matrix.postRotate(90); break;
            case ExifInterface.ORIENTATION_ROTATE_180: matrix.postRotate(180); break;
            case ExifInterface.ORIENTATION_ROTATE_270: matrix.postRotate(270); break;
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: matrix.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL: matrix.postScale(1, -1); break;
            default: break;
        }
        if (matrix.isIdentity()) return bitmap;
        Bitmap rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
        if (rotated != bitmap) bitmap.recycle();
        return rotated;
    }

    private Bitmap scaleToMaxEdge(Bitmap bitmap, int maxEdge) {
        int w = bitmap.getWidth();
        int h = bitmap.getHeight();
        int longEdge = Math.max(w, h);
        if (longEdge <= maxEdge) return bitmap;
        float ratio = (float) maxEdge / longEdge;
        return Bitmap.createScaledBitmap(
            bitmap, Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio)), true);
    }

    private void cleanupPending() {
        try {
            if (pendingPhotoUri != null) {
                getContext().revokeUriPermission(pendingPhotoUri,
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            }
        } catch (Exception ignored) { }
        try {
            if (pendingPhotoFile != null && pendingPhotoFile.exists()) pendingPhotoFile.delete();
        } catch (Exception ignored) { }
        pendingPhotoFile = null;
        pendingPhotoUri = null;
    }
}
