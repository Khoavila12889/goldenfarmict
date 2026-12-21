package com.goldenfarm.ict;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Cập nhật APK ngay trong app (không qua trình duyệt):
 * tải APK từ máy chủ công ty -> kiểm SHA-256 + package + versionCode +
 * chữ ký trùng bản đang cài -> mở trình cài đặt hệ thống cài đè.
 * Chỉ chấp nhận URL https trên noibo.canhdongvang.vn.
 */
@CapacitorPlugin(name = "GfApkUpdater")
public class GfApkUpdaterPlugin extends Plugin {

    private static final String ALLOWED_HOST = "noibo.canhdongvang.vn";
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private volatile boolean busy = false;
    private volatile File downloadedFile = null;
    private volatile String downloadedSha = "";
    private volatile int downloadedCode = 0;

    private boolean canInstall() {
        return Build.VERSION.SDK_INT < 26
            || getContext().getPackageManager().canRequestPackageInstalls();
    }

    @PluginMethod
    public void getState(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("canInstall", canInstall());
        ret.put("busy", busy);
        ret.put("downloaded", downloadedFile != null && downloadedFile.isFile());
        ret.put("downloadedVersionCode", downloadedCode);
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Không mở được trang cấp quyền cài đặt: " + e.getMessage());
        }
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("url", "");
        String sha = (call.getString("sha256", "") == null ? "" : call.getString("sha256", "")).trim().toLowerCase();
        Integer codeBox = call.getInt("versionCode", 0);
        int expectedCode = codeBox == null ? 0 : codeBox;
        String versionNameRaw = call.getString("versionName", "");
        if (versionNameRaw == null) versionNameRaw = "";
        final String versionName = versionNameRaw.replaceAll("[^A-Za-z0-9._-]", "");
        if (busy) { call.reject("Đang tải bản cập nhật, vui lòng chờ."); return; }
        if (url == null || !url.startsWith("https://" + ALLOWED_HOST + "/")) {
            call.reject("Địa chỉ tải không hợp lệ."); return;
        }
        if (!sha.matches("[0-9a-f]{64}")) {
            call.reject("Thiếu mã kiểm tra SHA-256 của bản APK."); return;
        }
        if (expectedCode <= currentVersionCode()) {
            call.reject("Bản APK trên máy chủ không mới hơn bản đang dùng."); return;
        }
        busy = true;
        executor.execute(() -> {
            try {
                File file = download(url, versionName, expectedCode);
                emit("verifying", 100, "Đang kiểm tra bản cài…");
                verify(file, sha, expectedCode);
                downloadedFile = file;
                downloadedSha = sha;
                downloadedCode = expectedCode;
                busy = false;
                if (!canInstall()) {
                    JSObject ret = new JSObject();
                    ret.put("status", "need_permission");
                    call.resolve(ret);
                    return;
                }
                launchInstaller(file);
                JSObject ret = new JSObject();
                ret.put("status", "installing");
                call.resolve(ret);
            } catch (Exception e) {
                busy = false;
                call.reject(e.getMessage() == null ? "Tải bản cập nhật thất bại." : e.getMessage());
            }
        });
    }

    /** Sau khi người dùng cấp quyền "cài ứng dụng không rõ nguồn": cài file đã tải+kiểm. */
    @PluginMethod
    public void installDownloaded(PluginCall call) {
        executor.execute(() -> {
            try {
                File file = downloadedFile;
                if (file == null || !file.isFile()) {
                    call.reject("Chưa có bản cài đã tải. Bấm Cập nhật để tải lại."); return;
                }
                verify(file, downloadedSha, downloadedCode);
                if (!canInstall()) {
                    JSObject ret = new JSObject();
                    ret.put("status", "need_permission");
                    call.resolve(ret);
                    return;
                }
                launchInstaller(file);
                JSObject ret = new JSObject();
                ret.put("status", "installing");
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "Không mở được trình cài đặt." : e.getMessage());
            }
        });
    }

    private void emit(String stage, int percent, String message) {
        JSObject data = new JSObject();
        data.put("stage", stage);
        data.put("percent", percent);
        data.put("message", message);
        notifyListeners("apkUpdateProgress", data);
    }

    private File download(String url, String versionName, int expectedCode) throws Exception {
        File dir = new File(getContext().getCacheDir(), "updates");
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("Không tạo được thư mục tải.");
        File target = new File(dir, versionName.isEmpty()
            ? "GoldenFarm-ICT-code" + expectedCode + ".apk"
            : "GoldenFarm-ICT-v" + versionName + "-code" + expectedCode + ".apk");
        File tmp = new File(dir, target.getName() + ".part");
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(60000);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestProperty("Accept", "application/vnd.android.package-archive");
        int http = conn.getResponseCode();
        if (http != 200) throw new Exception("Máy chủ trả lỗi HTTP " + http + " khi tải APK.");
        String finalHost = conn.getURL().getHost();
        if (!ALLOWED_HOST.equals(finalHost)) throw new Exception("Địa chỉ tải bị chuyển hướng không hợp lệ.");
        long total = conn.getContentLengthLong();
        long done = 0;
        int lastPercent = -1;
        try (InputStream in = conn.getInputStream();
             FileOutputStream out = new FileOutputStream(tmp)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                done += n;
                int percent = total > 0 ? (int) Math.min(99, done * 100 / total) : 0;
                if (percent != lastPercent) {
                    lastPercent = percent;
                    emit("downloading", percent, "Đang tải bản mới… " + percent + "%");
                }
            }
            out.flush();
        } finally {
            conn.disconnect();
        }
        if (total > 0 && done != total) {
            tmp.delete();
            throw new Exception("Tải chưa đủ dữ liệu (" + done + "/" + total + " byte). Thử lại.");
        }
        if (target.exists()) target.delete();
        if (!tmp.renameTo(target)) throw new Exception("Không lưu được file APK đã tải.");
        return target;
    }

    private int currentVersionCode() {
        try {
            PackageInfo info = getContext().getPackageManager()
                .getPackageInfo(getContext().getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28
                ? (int) info.getLongVersionCode() : info.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    private Set<String> certDigests(PackageInfo info) throws Exception {
        Set<String> out = new HashSet<>();
        Signature[] sigs;
        if (Build.VERSION.SDK_INT >= 28 && info.signingInfo != null) {
            sigs = info.signingInfo.hasMultipleSigners()
                ? info.signingInfo.getApkContentsSigners()
                : info.signingInfo.getSigningCertificateHistory();
        } else {
            sigs = info.signatures;
        }
        if (sigs == null) return out;
        for (Signature s : sigs) {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(s.toByteArray());
            StringBuilder sb = new StringBuilder();
            for (byte b : digest) sb.append(String.format("%02x", b));
            out.add(sb.toString());
        }
        return out;
    }

    private void verify(File file, String expectedSha, int expectedCode) throws Exception {
        // 1) SHA-256 khớp metadata máy chủ công bố.
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) md.update(buf, 0, n);
        }
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) sb.append(String.format("%02x", b));
        if (!expectedSha.equals(sb.toString())) {
            file.delete();
            throw new Exception("File tải về không khớp mã kiểm tra SHA-256. Đã xoá, hãy thử lại.");
        }
        // 2) Đúng package + versionCode mong đợi và mới hơn bản đang cài.
        int flags = Build.VERSION.SDK_INT >= 28
            ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageManager pm = getContext().getPackageManager();
        PackageInfo archive = pm.getPackageArchiveInfo(file.getAbsolutePath(), flags);
        if (archive == null) throw new Exception("File APK không đọc được.");
        if (!getContext().getPackageName().equals(archive.packageName)) {
            throw new Exception("Bản cài không phải GoldenFarm.");
        }
        int archiveCode = Build.VERSION.SDK_INT >= 28
            ? (int) archive.getLongVersionCode() : archive.versionCode;
        if (archiveCode != expectedCode || archiveCode <= currentVersionCode()) {
            throw new Exception("Phiên bản APK không đúng (máy chủ " + expectedCode
                + ", file " + archiveCode + ").");
        }
        // 3) Chữ ký trùng bản đang cài (cài đè được, không phải app giả mạo).
        PackageInfo current = pm.getPackageInfo(getContext().getPackageName(), flags);
        Set<String> currentCerts = certDigests(current);
        Set<String> archiveCerts = certDigests(archive);
        if (currentCerts.isEmpty() || archiveCerts.isEmpty()
                || !currentCerts.containsAll(archiveCerts)) {
            throw new Exception("Chữ ký bản cài không khớp bản GoldenFarm đang dùng.");
        }
    }

    private void launchInstaller(File file) {
        Uri uri = FileProvider.getUriForFile(
            getContext(), getContext().getPackageName() + ".fileprovider", file);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
            | Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
    }
}
