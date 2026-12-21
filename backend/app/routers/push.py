# -*- coding: utf-8 -*-
"""
Router thông báo đẩy — /api/push

- GET  /api/push/vapid-public-key : khoá VAPID cho PWA đăng ký Web Push
- POST /api/push/subscribe        : lưu đăng ký (kind 'web' kèm subscription,
                                    kind 'fcm' kèm token) cho user đang đăng nhập
- POST /api/push/unsubscribe      : xoá đăng ký theo endpoint/token
- POST /api/push/test             : bắn 1 push thử cho chính user (kiểm tra)

User lấy từ phiên đăng nhập (verify_session) — không tin user_code trong body.
"""

from typing import Optional
import asyncio
import time

from fastapi import APIRouter, Body, Depends, Header, HTTPException

from ..core.auth import verify_session
from ..core import push as push_core

router = APIRouter(prefix="/api/push", tags=["push"])


def _require_user(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
) -> dict:
    return verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)


@router.get("/vapid-public-key")
def vapid_public_key(user: dict = Depends(_require_user)):
    return {"key": push_core.get_vapid_public_key()}


@router.post("/subscribe")
def subscribe(payload: dict = Body({}),
              user: dict = Depends(_require_user),
              user_agent: Optional[str] = Header(None, alias="User-Agent")):
    user_code = user.get("user_code")
    kind = (payload.get("kind") or "").strip()
    if kind == "web":
        sub = payload.get("subscription") or {}
        endpoint = (sub.get("endpoint") or "").strip()
        keys = sub.get("keys") or {}
        if not endpoint or not keys.get("p256dh") or not keys.get("auth"):
            raise HTTPException(status_code=400, detail="Thiếu thông tin subscription")
        push_core.save_subscription(
            user_code, "web", endpoint, keys["p256dh"], keys["auth"], user_agent
        )
    elif kind == "fcm":
        token = (payload.get("token") or "").strip()
        if not token:
            raise HTTPException(status_code=400, detail="Thiếu FCM token")
        push_core.save_subscription(user_code, "fcm", token, None, None, user_agent)
    else:
        raise HTTPException(status_code=400, detail="kind phải là 'web' hoặc 'fcm'")
    return {"success": True}


@router.post("/unsubscribe")
def unsubscribe(payload: dict = Body({}), user: dict = Depends(_require_user)):
    endpoint = (payload.get("endpoint") or payload.get("token") or "").strip()
    if endpoint:
        push_core.delete_subscription(endpoint)
    return {"success": True}


@router.post("/test")
def test_push(user: dict = Depends(_require_user)):
    push_core.notify_user(
        user.get("user_code"),
        "GoldenFarm",
        "Thông báo thử — tính năng thông báo đẩy đã hoạt động.",
        "/",
    )
    return {"success": True}


_probe_last_run = 0.0

def _require_admin(user: dict = Depends(_require_user)) -> dict:
    if user.get("user_role") != "admin":
        raise HTTPException(status_code=403, detail="Chỉ admin được kiểm tra tín hiệu thiết bị")
    return user

@router.get("/admin/probe")
def device_probe_status(user: dict = Depends(_require_admin)):
    from app.routers.chat import manager
    snap = manager.presence_snapshot()
    online = [c for c, v in snap.items() if v.get("status") == "online"]
    data = push_core.probe_status()
    data["ws"] = {"online_users": len(online), "connected_users": len(manager.active_connections()),
                  "local_sockets": sum(len(v) for v in manager._by_code.values())}
    return {"status": "success", "data": data}

@router.post("/admin/probe")
async def device_probe_run(user: dict = Depends(_require_admin)):
    global _probe_last_run
    now = time.time()
    if now - _probe_last_run < 5:
        raise HTTPException(status_code=429, detail="Vừa gửi tín hiệu kiểm tra, đợi vài giây rồi thử lại")
    _probe_last_run = now
    from app.routers.chat import manager
    snap = manager.presence_snapshot()
    online = [c for c, v in snap.items() if v.get("status") == "online"]
    ws = {"online_users": len(online), "connected_users": len(manager.active_connections()),
          "local_sockets": sum(len(v) for v in manager._by_code.values()),
          "success": 0, "failed": 0, "error": None}
    try:
        await manager.broadcast_all_online({"type": "device_probe", "silent": True})
        ws["success"] = ws["connected_users"]
    except Exception as exc:
        ws["failed"] = ws["connected_users"]; ws["error"] = type(exc).__name__
    loop = asyncio.get_running_loop()
    result = await loop.run_in_executor(None, push_core.probe_all, user.get("user_code") or "admin")
    result["ws"] = ws
    push_core.save_probe_result(result)
    return {"status": "success", "data": result}
