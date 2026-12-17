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
    return FileResponse(path, media_type="application/zip", filename=name)


@router.get("/version")
def apk_version():
    latest = _latest()
    return {
        "apk_version_code": latest.get("apk_version_code"),
        "apk_version_name": latest.get("apk_version_name"),
        "bundle_version": latest.get("bundle_version"),
        "notes": latest.get("notes") or "",
        "apk_url": "https://noibo.canhdongvang.vn/api/app/apk",
    }


@router.get("/apk")
def download_apk():
    path = os.path.join(RELEASES_DIR, "latest.apk")
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Chưa có bản APK trên server")
    return FileResponse(
        path,
        media_type="application/vnd.android.package-archive",
        filename="GoldenFarm-ICT.apk",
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

    logging.warning(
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
