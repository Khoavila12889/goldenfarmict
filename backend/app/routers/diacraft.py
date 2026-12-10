"""Gate DiaCraft static editor behind per-user module permission 'drawio'.

Flow: frontend (already permission-checked in UI) calls
POST /api/diacraft/authorize with session headers; backend re-checks the
effective RBAC permission (User > Department > Role, admin always allowed)
and sets a short-lived HttpOnly cookie scoped to /diacraft.
nginx auth_request calls GET /api/diacraft/verify for every /diacraft/
asset; without a valid cookie the editor files are not served at all.
"""
import hashlib
import hmac
import time
from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Request, Response

from ..core.auth import _session_secret, verify_session
from .auth import _get_effective_permissions

router = APIRouter(prefix="/api/diacraft", tags=["diacraft"])

COOKIE_NAME = "gf_diacraft"
COOKIE_TTL = 12 * 3600  # 12 hours


def _sign(code: str, exp: int) -> str:
    msg = f"diacraft:{code}:{exp}".encode("utf-8")
    return hmac.new(_session_secret().encode("utf-8"), msg, hashlib.sha256).hexdigest()


def _make_cookie(code: str) -> str:
    exp = int(time.time()) + COOKIE_TTL
    return f"{code}.{exp}.{_sign(code, exp)}"


def _valid_cookie(value: Optional[str]) -> bool:
    if not value:
        return False
    parts = value.split(".")
    if len(parts) != 3:
        return False
    code, exp_s, sig = parts
    try:
        exp = int(exp_s)
    except ValueError:
        return False
    if exp < int(time.time()):
        return False
    return hmac.compare_digest(sig, _sign(code, exp))


@router.post("/authorize")
def authorize(
    response: Response,
    x_user_code: Optional[str] = Header(default=None),
    x_user_role: Optional[str] = Header(default=None),
    x_user_dept: Optional[str] = Header(default=None),
    x_user_token: Optional[str] = Header(default=None),
):
    identity = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    code = (x_user_code or "").strip()
    role = identity.get("user_role") or x_user_role or "user"
    if role != "admin":
        perms = _get_effective_permissions(code)
        drawio = perms.get("drawio") or {}
        if not drawio.get("can_view"):
            raise HTTPException(status_code=403, detail="Chưa được cấp quyền module Vẽ sơ đồ")
    response.set_cookie(
        COOKIE_NAME,
        _make_cookie(code),
        max_age=COOKIE_TTL,
        path="/diacraft",
        httponly=True,
        samesite="lax",
    )
    return {"success": True}


@router.get("/verify")
def verify(request: Request):
    if _valid_cookie(request.cookies.get(COOKIE_NAME)):
        return Response(status_code=200)
    raise HTTPException(status_code=401, detail="Chưa được cấp quyền DiaCraft")
