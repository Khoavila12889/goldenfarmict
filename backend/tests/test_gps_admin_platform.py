from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.routers.gps_attendance import _require_gps_platform


def req(path):
    return SimpleNamespace(url=SimpleNamespace(path=path))


@pytest.mark.parametrize(
    "path",
    [
        "/api/gps-attendance/admin/user-offices",
        "/api/gps-attendance/admin/pings",
        "/api/gps-attendance/admin/notifications",
        "/api/gps-attendance/firebase/status",
        "/api/gps-attendance/firebase/sync",
    ],
)
def test_admin_management_endpoints_are_not_platform_locked(path):
    assert _require_gps_platform(req(path), "web") is None
    assert _require_gps_platform(req(path), None) is None


@pytest.mark.parametrize(
    "path",
    [
        "/api/gps-attendance/state",
        "/api/gps-attendance/check-in",
        "/api/gps-attendance/check-out",
        "/api/gps-attendance/ping",
        "/api/gps-attendance/history",
        "/api/gps-attendance/notifications",
    ],
)
def test_employee_gps_endpoints_still_block_web(path):
    with pytest.raises(HTTPException) as exc:
        _require_gps_platform(req(path), "web")
    assert exc.value.status_code == 403


@pytest.mark.parametrize("platform", ["apk-android", "ios-pwa"])
def test_employee_gps_endpoints_allow_app_platforms(platform):
    assert _require_gps_platform(req("/api/gps-attendance/state"), platform) is None


def test_admin_or_attendance_edit_permission_gate(monkeypatch):
    from app.routers import gps_attendance

    assert gps_attendance._require_admin_or_edit(
        {"user_code": "admin", "user_role": "admin"}
    ) is None

    monkeypatch.setattr(
        gps_attendance,
        "_get_effective_permissions",
        lambda code: {"attendance": {"can_view": True, "can_edit": True}},
    )
    assert gps_attendance._require_admin_or_edit(
        {"user_code": "editor", "user_role": "user"}
    ) is None

    monkeypatch.setattr(
        gps_attendance,
        "_get_effective_permissions",
        lambda code: {"attendance": {"can_view": True, "can_edit": False}},
    )
    with pytest.raises(HTTPException) as exc:
        gps_attendance._require_admin_or_edit(
            {"user_code": "normal", "user_role": "user"}
        )
    assert exc.value.status_code == 403
