# -*- coding: utf-8 -*-
"""
Router cập nhật app — /api/app (không cần đăng nhập; plugin OTA gọi từ native)

Cơ chế 2 lớp cho app nội bộ GoldenFarm ICT:
1) OTA bundle web (Capgo CapacitorUpdater, self-hosted): POST /api/app/update
   nhận version bundle hiện tại của máy; nếu server có bundle mới hơn thì trả
   {version, url, checksum} để app tự tải, áp dụng ở lần mở sau.
2) APK native: GET /api/app/version (metadata bản APK mới nhất) và
   GET /api/app/apk (file APK) — khi bản mới có thay đổi native, app hiện
   banner mời cập nhật.

Dữ liệu phát hành nằm ở thư mục APP_RELEASES_DIR (mặc định /app-releases):
  latest.json  {"bundle_version": "1.0.10", "bundle_file": "1.0.10.zip",
                "bundle_sha256": "...", "apk_version_code": 11,
                "apk_version_name": "1.0.10", "notes": ""}
  bundles/<bundle_file>, latest.apk
"""

import hashlib
import json
import os
import re

from fastapi import APIRouter, Body, HTTPException
from fastapi.responses import FileResponse

router = APIRouter(prefix="/api/app", tags=["app-update"])

RELEASES_DIR = os.environ.get("APP_RELEASES_DIR", "/app-releases")
_SAFE_NAME = re.compile(r"^[A-Za-z0-9._-]+$")


def _latest() -> dict:
    try:
        with open(os.path.join(RELEASES_DIR, "latest.json"), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


@router.post("/update")
def ota_update(payload: dict = Body({})):
    """Capgo self-hosted: trả bundle mới nếu version_name của máy cũ hơn."""
    latest = _latest()
    bundle_version = (latest.get("bundle_version") or "").strip()
    bundle_file = (latest.get("bundle_file") or "").strip()
    current = (payload.get("version_name") or "").strip()
    if not bundle_version or not bundle_file or current == bundle_version:
        return {}
    path = os.path.join(RELEASES_DIR, "bundles", bundle_file)
    if not os.path.isfile(path):
        return {}
    return {
        "version": bundle_version,
        "url": f"https://noibo.canhdongvang.vn/api/app/bundles/{bundle_file}",
        "checksum": latest.get("bundle_sha256") or "",
        "notes": latest.get("notes") or "",
        "forceUpdate": bool(latest.get("force_update")),
        "session_key": "",
    }


@router.get("/bundles/{name}")
def download_bundle(name: str):
    if not _SAFE_NAME.match(name) or ".." in name:
        raise HTTPException(status_code=400, detail="Tên file không hợp lệ")
    path = os.path.join(RELEASES_DIR, "bundles", name)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Không thấy bundle")
    return FileResponse(path, media_type="application/zip", filename=name, headers={"X-Accel-Buffering": "no", "Cache-Control": "no-cache, no-transform"})


def _apk_filename(latest=None) -> str:
    """Tên file APK tải xuống ghi rõ version + code, tránh trùng tên
    GoldenFarm-ICT.apk / (1) / (2)... trong thư mục Downloads."""
    latest = latest if latest is not None else _latest()
    version = re.sub(r"[^A-Za-z0-9._-]", "", str(latest.get("apk_version_name") or "").strip())
    code = latest.get("apk_version_code")
    if version and code:
        return f"GoldenFarm-ICT-v{version}-code{code}.apk"
    if version:
        return f"GoldenFarm-ICT-v{version}.apk"
    return "GoldenFarm-ICT.apk"


_apk_hash_cache = {"key": None, "sha256": "", "size": 0}


def _apk_sha256_size():
    """SHA-256 + dung lượng latest.apk (cache theo mtime/size) để app
    kiểm tra file tải trong app trước khi mở trình cài đặt."""
    path = os.path.join(RELEASES_DIR, "latest.apk")
    try:
        st = os.stat(path)
    except OSError:
        return "", 0
    key = (st.st_mtime_ns, st.st_size)
    if _apk_hash_cache["key"] != key:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
        _apk_hash_cache.update(key=key, sha256=h.hexdigest(), size=st.st_size)
    return _apk_hash_cache["sha256"], _apk_hash_cache["size"]


@router.get("/version")
def apk_version():
    latest = _latest()
    sha256, size = _apk_sha256_size()
    return {
        "apk_version_code": latest.get("apk_version_code"),
        "apk_version_name": latest.get("apk_version_name"),
        "apk_sha256": latest.get("apk_sha256") or sha256,
        "apk_size": latest.get("apk_size") or size,
        "bundle_version": latest.get("bundle_version"),
        "notes": latest.get("notes") or "",
        "apk_filename": _apk_filename(latest),
        "apk_url": f"https://noibo.canhdongvang.vn/api/app/apk/{_apk_filename(latest)}",
    }


@router.get("/apk")
@router.get("/apk/{filename}")
def download_apk(filename: str = ""):
    path = os.path.join(RELEASES_DIR, "latest.apk")
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Chưa có bản APK trên server")
    return FileResponse(
        path,
        media_type="application/vnd.android.package-archive",
        filename=_apk_filename(),
        headers={"X-Accel-Buffering": "no", "Cache-Control": "no-cache, no-transform"},
    )


@router.post("/client-error")
def client_error(payload: dict = Body({})):
    """Nhận báo lỗi render từ app/web (error boundary) để chẩn đoán từ log.

    Không cần đăng nhập vì lỗi có thể xảy ra trước khi login; chỉ ghi log
    đã cắt ngắn, không lưu token/mật khẩu, không trả dữ liệu nhạy cảm.
    """
    import logging

    def _clip(value, limit):
        return str(value or "")[:limit].replace("\n", " | ")

    # logging.warning root khong ra docker logs (khong handler/level):
    # dung logger uvicorn.error de log client-error thay duoc khi check log.
    logging.getLogger("uvicorn.error").warning(
        "[client-error] code=%s scope=%s version=%s user=%s path=%s message=%s stack=%s component=%s ua=%s",
        _clip(payload.get("code"), 32),
        _clip(payload.get("scope"), 64),
        _clip(payload.get("app_version"), 32),
        _clip(payload.get("user_code"), 32),
        _clip(payload.get("path"), 200),
        _clip(payload.get("message"), 500),
        _clip(payload.get("stack"), 3000),
        _clip(payload.get("component_stack"), 2000),
        _clip(payload.get("user_agent"), 300),
    )
    return {"ok": True}
