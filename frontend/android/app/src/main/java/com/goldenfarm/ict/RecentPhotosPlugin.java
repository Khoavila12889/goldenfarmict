package com.goldenfarm.ict;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Size;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;

@CapacitorPlugin(
    name = "RecentPhotos",
    permissions = {
        @Permission(alias = "photos", strings = { Manifest.permission.READ_MEDIA_IMAGES }),
        @Permission(alias = "photosSelected", strings = { "android.permission.READ_MEDIA_VISUAL_USER_SELECTED" }),
        @Permission(alias = "storage", strings = { Manifest.permission.READ_EXTERNAL_STORAGE })
    }
)
public class RecentPhotosPlugin extends Plugin {
    private static final int MAX_PHOTO_BYTES = 10 * 1024 * 1024;

    private boolean hasPhotoAccess() {
        if (Build.VERSION.SDK_INT >= 34) {
            return getPermissionState("photos") == PermissionState.GRANTED
                || getPermissionState("photosSelected") == PermissionState.GRANTED;
        }
        if (Build.VERSION.SDK_INT >= 33) {
            return getPermissionState("photos") == PermissionState.GRANTED;
        }
        return getPermissionState("storage") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void getRecentPhotos(PluginCall call) {
        if (!hasPhotoAccess()) {
            if (Build.VERSION.SDK_INT >= 34) {
                requestPermissionForAliases(new String[] { "photos", "photosSelected" }, call, "photoPermissionCallback");
            } else if (Build.VERSION.SDK_INT >= 33) {
                requestPermissionForAlias("photos", call, "photoPermissionCallback");
            } else {
                requestPermissionForAlias("storage", call, "photoPermissionCallback");
            }
            return;
        }
        loadRecentPhotos(call);
    }

    @PermissionCallback
    private void photoPermissionCallback(PluginCall call) {
        if (!hasPhotoAccess()) {
            call.reject("Chưa được cấp quyền xem ảnh trên điện thoại.");
            return;
        }
        loadRecentPhotos(call);
    }

    private void loadRecentPhotos(PluginCall call) {
        int limit = Math.max(1, Math.min(call.getInt("limit", 60), 120));
        JSArray photos = new JSArray();
        ContentResolver resolver = getContext().getContentResolver();
        Uri collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
        String[] projection = {
            MediaStore.Images.Media._ID,
            MediaStore.Images.Media.DISPLAY_NAME,
            MediaStore.Images.Media.MIME_TYPE,
            MediaStore.Images.Media.SIZE,
            MediaStore.Images.Media.DATE_ADDED
        };
        String sort = MediaStore.Images.Media.DATE_ADDED + " DESC";
        try (Cursor cursor = resolver.query(collection, projection, null, null, sort)) {
            if (cursor == null) throw new IllegalStateException("Không đọc được thư viện ảnh.");
            int idCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media._ID);
            int nameCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.DISPLAY_NAME);
            int mimeCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.MIME_TYPE);
            int sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.SIZE);
            int dateCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.DATE_ADDED);
            while (cursor.moveToNext() && photos.length() < limit) {
                long id = cursor.getLong(idCol);
                String mime = cursor.getString(mimeCol);
                if (mime == null || !(mime.equals("image/jpeg") || mime.equals("image/png") || mime.equals("image/webp"))) continue;
                long size = cursor.getLong(sizeCol);
                if (size <= 0 || size > MAX_PHOTO_BYTES) continue;
                Uri uri = ContentUris.withAppendedId(collection, id);
                String thumbnail = null;
                try {
                    Bitmap bitmap;
                    if (Build.VERSION.SDK_INT >= 29) {
                        bitmap = resolver.loadThumbnail(uri, new Size(360, 360), null);
                    } else {
                        bitmap = MediaStore.Images.Thumbnails.getThumbnail(
                            resolver, id, MediaStore.Images.Thumbnails.MINI_KIND, null);
                    }
                    if (bitmap != null) {
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        bitmap.compress(Bitmap.CompressFormat.JPEG, 78, out);
                        thumbnail = "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
                        bitmap.recycle();
                    }
                } catch (Exception ignored) {}
                if (thumbnail == null) continue;
                JSObject photo = new JSObject();
                photo.put("id", String.valueOf(id));
                photo.put("name", cursor.getString(nameCol));
                photo.put("mimeType", mime);
                photo.put("size", size);
                photo.put("dateAdded", cursor.getLong(dateCol));
                photo.put("thumbnail", thumbnail);
                photos.put(photo);
            }
        } catch (Exception e) {
            call.reject("Không đọc được ảnh gần đây: " + e.getMessage());
            return;
        }
        JSObject result = new JSObject();
        result.put("photos", photos);
        call.resolve(result);
    }

    @PluginMethod
    public void getPhotoData(PluginCall call) {
        String idText = call.getString("id");
        if (idText == null || idText.isEmpty()) {
            call.reject("Thiếu mã ảnh.");
            return;
        }
        if (!hasPhotoAccess()) {
            call.reject("Chưa được cấp quyền xem ảnh trên điện thoại.");
            return;
        }
        try {
            long id = Long.parseLong(idText);
            Uri uri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
            ContentResolver resolver = getContext().getContentResolver();
            String mime = resolver.getType(uri);
            if (mime == null) mime = "image/jpeg";
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = resolver.openInputStream(uri)) {
                if (in == null) throw new IllegalStateException("Không mở được ảnh.");
                byte[] buffer = new byte[64 * 1024];
                int read;
                int total = 0;
                while ((read = in.read(buffer)) != -1) {
                    total += read;
                    if (total > MAX_PHOTO_BYTES) {
                        call.reject("Ảnh vượt quá giới hạn 10MB.");
                        return;
                    }
                    out.write(buffer, 0, read);
                }
            }
            JSObject result = new JSObject();
            result.put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            result.put("mimeType", mime);
            result.put("size", out.size());
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Không lấy được ảnh đã chọn: " + e.getMessage());
        }
    }
}
