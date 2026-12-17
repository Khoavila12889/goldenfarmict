"""
Monitor Router - Enterprise System & Realtime Observability for Admins.

Inspired by Beszel, Uptime Kuma, and Netdata:
- Host & Container Golden Signals (CPU %, RAM %, Disk %, Load Avg, Process RSS)
- Service Probes (FastAPI, PostgreSQL latency/connections/size/cache-hit, TURN/STUN, Chat WS)
- Auto User/Online Presence Tracking (multi-device sockets, department breakdown, in-call status)
- WebRTC Audio/Video Frequency Telemetry & Call Logs
- In-memory Time-Series History & Smart Threshold Alerts
"""
from collections import deque
from datetime import datetime, timezone
import os
import shutil
import socket
from threading import Lock
import time

from fastapi import APIRouter, Header, HTTPException

from ..core.auth import verify_session, get_recent_api_activity
from ..core.db import fetchall, fetchone

router = APIRouter(prefix="/api/monitor", tags=["monitor"])

_START_TIME = time.time()
_CPU_LOCK = Lock()
_PREV_CPU: tuple[int, int] | None = None
_HISTORY_LOCK = Lock()
_METRICS_HISTORY = deque(maxlen=40)
_LAST_HISTORY_TS = 0.0


def _chat_manager():
    """Import ConnectionManager của chat (tránh vòng lặp import tại module top-level)."""
    try:
        from .chat import manager as chat_manager
        return chat_manager
    except Exception:
        return None


def _call_media_snapshot() -> dict:
    """Lấy telemetry tần số âm thanh/video cuộc gọi & log chat_call.log cho trang Giám sát."""
    try:
        from .chat import get_call_monitor_snapshot
        return get_call_monitor_snapshot(log_lines=80)
    except Exception:
        return {"summary": {}, "telemetry": [], "call_logs": []}


def _read_cpu_pct() -> float | None:
    """Tính % CPU từ /proc/stat delta (nhẹ như Beszel/Netdata, không cần psutil)."""
    global _PREV_CPU
    try:
        with open("/proc/stat", "r", encoding="utf-8") as f:
            first = f.readline().strip().split()
        if not first or first[0] != "cpu":
            return None
        nums = [int(x) for x in first[1:9]]
        idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
        total = sum(nums)
        with _CPU_LOCK:
            prev = _PREV_CPU
            _PREV_CPU = (total, idle)
        if prev is None:
            return 0.0
        dt = total - prev[0]
        di = idle - prev[1]
        if dt <= 0:
            return 0.0
        return round(max(0.0, min(100.0, (1.0 - (di / dt)) * 100.0)), 1)
    except Exception:
        return None


def _read_mem_info() -> dict:
    try:
        info = {}
        with open("/proc/meminfo", "r", encoding="utf-8") as f:
            for line in f:
                parts = line.split()
                if len(parts) >= 2:
                    info[parts[0].rstrip(":")] = int(parts[1])
        total_kb = info.get("MemTotal", 0)
        avail_kb = info.get("MemAvailable", info.get("MemFree", 0))
        used_kb = max(0, total_kb - avail_kb)
        pct = round((used_kb / total_kb) * 100.0, 1) if total_kb > 0 else None
        return {
            "mem_total_mb": round(total_kb / 1024, 1) if total_kb else None,
            "mem_used_mb": round(used_kb / 1024, 1) if total_kb else None,
            "mem_pct": pct,
        }
    except Exception:
        return {"mem_total_mb": None, "mem_used_mb": None, "mem_pct": None}


def _read_proc_rss_mb() -> float | None:
    try:
        with open("/proc/self/status", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    kb = int(line.split()[1])
                    return round(kb / 1024, 1)
    except Exception:
        return None
    return None


def _system_metrics() -> dict:
    mem = _read_mem_info()
    try:
        du = shutil.disk_usage("/")
        disk_total_gb = round(du.total / (1024 ** 3), 1)
        disk_used_gb = round(du.used / (1024 ** 3), 1)
        disk_pct = round((du.used / du.total) * 100.0, 1) if du.total > 0 else None
    except Exception:
        disk_total_gb = disk_used_gb = disk_pct = None
    try:
        l1, l5, l15 = os.getloadavg()
        load_avg = [round(l1, 2), round(l5, 2), round(l15, 2)]
    except Exception:
        load_avg = None
    return {
        "hostname": socket.gethostname(),
        "cpu_cores": os.cpu_count() or 1,
        "cpu_pct": _read_cpu_pct(),
        "load_avg": load_avg,
        **mem,
        "disk_total_gb": disk_total_gb,
        "disk_used_gb": disk_used_gb,
        "disk_pct": disk_pct,
        "proc_rss_mb": _read_proc_rss_mb(),
    }


def _probe_turn() -> dict:
    public_host = (os.environ.get("TURN_PUBLIC_HOST") or os.environ.get("VPS_IP") or "").strip()
    port = int(os.environ.get("TURN_PORT") or 3478)
    targets = [t for t in (public_host, "host.docker.internal", "127.0.0.1") if t]
    for target in targets:
        t0 = time.perf_counter()
        try:
            with socket.create_connection((target, port), timeout=0.5):
                ms = round((time.perf_counter() - t0) * 1000, 1)
                return {
                    "key": "turn",
                    "name": "TURN/STUN Voice",
                    "status": "up",
                    "latency_ms": ms,
                    "detail": f"{public_host or target}:{port} sẵn sàng relay",
                }
        except Exception:
            continue
    return {
        "key": "turn",
        "name": "TURN/STUN Voice",
        "status": "down",
        "latency_ms": None,
        "detail": f"Không kết nối được {public_host or 'host.docker.internal'}:{port}",
    }


def _online_users_with_presence(call_media: dict) -> tuple[list, dict]:
    """Lấy danh sách user online/recent tự động từ CẢ Chat WebSocket VÀ hoạt động App/Web toàn hệ thống."""
    mgr = _chat_manager()
    now_ts = time.time()
    in_call_users = {
        str(it.get("user_code") or "")
        for it in (call_media.get("telemetry") or [])
        if it.get("user_code") and (now_ts - float(it.get("ts") or 0)) <= 20
    }

    ws_snapshot = {}
    ws_active_codes = []
    if mgr is not None:
        try:
            ws_snapshot = mgr.presence_snapshot()
        except Exception:
            ws_snapshot = {}
        try:
            ws_active_codes = mgr.active_connections()
        except Exception:
            ws_active_codes = []

    api_activity = get_recent_api_activity(online_window_sec=180.0, recent_window_sec=600.0)

    # Gộp tất cả user đang có kết nối Chat WS HOẶC đang thao tác trên App/Web
    visible_codes = sorted(
        set(ws_active_codes)
        | {code for code, item in ws_snapshot.items() if item.get("status") in ("online", "recent")}
        | set(api_activity.keys())
    )

    info = {}
    if visible_codes:
        try:
            params = {f"code_{i}": code for i, code in enumerate(visible_codes)}
            placeholders = ", ".join(f":code_{i}" for i in range(len(visible_codes)))
            rows = fetchall(
                "SELECT employee_code, full_name, department, position FROM employees "
                f"WHERE employee_code IN ({placeholders}) AND (status = 'active' OR status = '')",
                params,
            )
            info = {r["employee_code"]: r for r in rows}
        except Exception:
            info = {}

    online_list = []
    recent_count = 0
    total_sockets = 0
    dept_counts: dict[str, int] = {}

    for code in visible_codes:
        p = ws_snapshot.get(code) or {}
        metas = list(getattr(mgr, "_by_code", {}).get(code) or ()) if mgr is not None else []
        sock_count = len(metas)
        total_sockets += sock_count

        api_info = api_activity.get(code)
        ws_online = sock_count > 0
        api_online = bool(api_info and api_info["status"] == "online")
        if ws_online or api_online:
            status = "online"
        else:
            status = "recent"
            recent_count += 1

        # Chọn mốc hoạt động gần nhất giữa Chat WS và API App/Web
        last_seen_iso = p.get("last_seen_at")
        api_ts = api_info["last_seen"] if api_info else None
        if api_ts is not None:
            api_iso = datetime.fromtimestamp(api_ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            if not last_seen_iso or api_iso > last_seen_iso:
                last_seen_iso = api_iso

        if ws_online and api_info:
            source = "Chat WS + App"
        elif ws_online:
            source = "Chat WS"
        else:
            source = "App / Web"

        emp = info.get(code, {})
        dept = emp.get("department") or "Chưa phân phòng"
        if status == "online":
            dept_counts[dept] = dept_counts.get(dept, 0) + 1
        online_list.append({
            "employee_code": code,
            "full_name": emp.get("full_name") or code,
            "department": emp.get("department") or "",
            "position": emp.get("position") or "",
            "status": status,
            "sockets": sock_count if sock_count > 0 else (1 if api_online else 0),
            "source": source,
            "last_seen_at": last_seen_iso,
            "in_call": code in in_call_users,
        })

    # Sắp xếp: đang gọi lên đầu -> online -> recent -> tên
    online_list.sort(key=lambda u: (
        0 if u["in_call"] else 1,
        0 if u["status"] == "online" else 1,
        (u["full_name"] or u["employee_code"]).lower(),
    ))

    by_dept = sorted(
        [{"department": k, "count": v} for k, v in dept_counts.items()],
        key=lambda x: (-x["count"], x["department"]),
    )
    online_only_count = sum(1 for u in online_list if u["status"] == "online")
    summary = {
        "online_count": online_only_count,
        "recent_count": recent_count,
        "total_sockets": total_sockets,
        "by_department": by_dept,
    }
    return online_list, summary


def _db_probe() -> tuple[bool, float | None, dict]:
    t0 = time.perf_counter()
    try:
        fetchone("SELECT 1 AS ok")
        ms = round((time.perf_counter() - t0) * 1000, 1)
    except Exception:
        return False, None, {}
    extra = {}
    try:
        row = fetchone(
            "SELECT "
            "(SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS connections, "
            "round(pg_database_size(current_database()) / 1048576.0, 1) AS size_mb, "
            "round(100.0 * sum(blks_hit) / NULLIF(sum(blks_hit) + sum(blks_read), 0), 1) AS cache_hit_pct "
            "FROM pg_stat_database WHERE datname = current_database()"
        ) or {}
        extra = {
            "connections": row.get("connections"),
            "size_mb": float(row["size_mb"]) if row.get("size_mb") is not None else None,
            "cache_hit_pct": float(row["cache_hit_pct"]) if row.get("cache_hit_pct") is not None else None,
        }
    except Exception:
        extra = {}
    return True, ms, extra


def _database_version() -> str | None:
    try:
        row = fetchone("SELECT version() AS version")
        version = row.get("version") if row else None
        return str(version).split(",", 1)[0] if version else None
    except Exception:
        return None


def _build_alerts(db_ok: bool, db_ms: float | None, sys_m: dict, turn_probe: dict,
                  module_counts: dict, call_media: dict) -> list[dict]:
    alerts = []
    if not db_ok:
        alerts.append({"level": "critical", "source": "PostgreSQL", "title": "Mất kết nối cơ sở dữ liệu", "detail": "Không thể truy vấn PostgreSQL."})
    elif db_ms is not None and db_ms > 400:
        alerts.append({"level": "warning", "source": "PostgreSQL", "title": f"Độ trễ DB cao ({db_ms} ms)", "detail": "Kiểm tra truy vấn chậm hoặc tải đĩa."})

    if sys_m.get("cpu_pct") is not None and sys_m["cpu_pct"] >= 85:
        alerts.append({"level": "critical", "source": "CPU", "title": f"CPU cao ({sys_m['cpu_pct']}%)", "detail": f"Load avg: {sys_m.get('load_avg')}"})
    if sys_m.get("mem_pct") is not None and sys_m["mem_pct"] >= 85:
        alerts.append({"level": "warning", "source": "RAM", "title": f"Bộ nhớ RAM cao ({sys_m['mem_pct']}%)", "detail": f"{sys_m.get('mem_used_mb')}/{sys_m.get('mem_total_mb')} MB"})
    if sys_m.get("disk_pct") is not None and sys_m["disk_pct"] >= 85:
        alerts.append({"level": "critical", "source": "Disk", "title": f"Ổ đĩa gần đầy ({sys_m['disk_pct']}%)", "detail": f"{sys_m.get('disk_used_gb')}/{sys_m.get('disk_total_gb')} GB"})

    if turn_probe.get("status") != "up":
        alerts.append({"level": "warning", "source": "TURN/STUN", "title": "TURN server không phản hồi", "detail": turn_probe.get("detail") or ""})

    cs = call_media.get("summary") or {}
    if cs.get("active_calls"):
        if (cs.get("audio_jitter_ms") or 0) > 50:
            alerts.append({"level": "warning", "source": "WebRTC Audio", "title": f"Jitter cuộc gọi cao ({cs['audio_jitter_ms']} ms)", "detail": "Âm thanh có thể hơi giật do mạng yếu."})
        if (cs.get("rtt_ms") or 0) > 300:
            alerts.append({"level": "warning", "source": "WebRTC Network", "title": f"Độ trễ cuộc gọi cao ({cs['rtt_ms']} ms)", "detail": "Kiểm tra Wi-Fi/4G hoặc đường truyền TURN."})

    pending_tickets = int(module_counts.get("tickets_pending") or 0)
    pending_approvals = int(module_counts.get("approvals_pending") or 0)
    if pending_tickets >= 10:
        alerts.append({"level": "info", "source": "Tickets", "title": f"Có {pending_tickets} ticket đang chờ xử lý", "detail": "Nên phân bổ xử lý sớm."})
    if pending_approvals >= 10:
        alerts.append({"level": "info", "source": "Phê duyệt", "title": f"Có {pending_approvals} phiếu duyệt đang chờ", "detail": "Kiểm tra mục Duyệt chờ xử lý."})

    return alerts


@router.get("/stats")
def monitor_stats(
    x_user_code: str | None = Header(None, alias="X-User-Code"),
    x_user_role: str | None = Header(None, alias="X-User-Role"),
    x_user_dept: str | None = Header(None, alias="X-User-Dept"),
    x_user_token: str | None = Header(None, alias="X-User-Token"),
):
    global _LAST_HISTORY_TS
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    if (user.get("user_role") or user.get("role")) != "admin":
        raise HTTPException(status_code=403, detail="Chỉ quản trị viên được xem thống kê hệ thống")

    db_ok, db_ms, db_extra = _db_probe()
    sys_m = _system_metrics()
    turn_probe = _probe_turn()
    call_media = _call_media_snapshot()

    if db_ok:
        try:
            counts = fetchone(
                "SELECT "
                "(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE') AS active_tables, "
                "(SELECT COUNT(*) FROM employees WHERE status='active') AS active_employees, "
                "(SELECT COUNT(*) FROM employees) AS total_employees, "
                "(SELECT COUNT(*) FROM tickets) AS tickets, "
                "(SELECT COUNT(*) FROM tickets WHERE status='Cho xu ly') AS tickets_pending, "
                "(SELECT COUNT(*) FROM todos) AS todos, "
                "(SELECT COUNT(*) FROM todos WHERE status='in_progress') AS todos_in_progress, "
                "(SELECT COUNT(*) FROM bookings WHERE status='active') AS bookings_active, "
                "(SELECT COUNT(*) FROM approval_requests WHERE status IN ('pending','in_progress')) AS approvals_pending, "
                "(SELECT COUNT(*) FROM equipment) AS equipment, "
                "(SELECT COUNT(*) FROM licenses) AS licenses, "
                "(SELECT COUNT(*) FROM storage_config WHERE is_active = TRUE) AS documents_configs"
            ) or {}
        except Exception:
            counts = {}
        db = {
            "status": "Connected",
            "version": _database_version(),
            "latency_ms": db_ms,
            "active_tables": counts.get("active_tables"),
            "active_employees": counts.get("active_employees"),
            "total_employees": counts.get("total_employees"),
            **db_extra,
        }
        module_counts = {
            "tickets": counts.get("tickets"),
            "tickets_pending": counts.get("tickets_pending"),
            "todos": counts.get("todos"),
            "todos_in_progress": counts.get("todos_in_progress"),
            "bookings_active": counts.get("bookings_active"),
            "approvals_pending": counts.get("approvals_pending"),
            "equipment": counts.get("equipment"),
            "licenses": counts.get("licenses"),
            "documents_configs": counts.get("documents_configs"),
        }
        recent_activity = fetchall(
            "SELECT * FROM ("
            "  SELECT 'ticket' AS type, title, status, updated_at FROM tickets"
            "  UNION ALL"
            "  SELECT 'todo' AS type, title, status, updated_at FROM todos"
            "  UNION ALL"
            "  SELECT 'approval' AS type, title, status, updated_at FROM approval_requests"
            ") t ORDER BY updated_at DESC LIMIT 20"
        )
    else:
        db = {"status": "Disconnected", "version": None, "latency_ms": None, "active_tables": None,
              "active_employees": None, "total_employees": None}
        module_counts = {
            "tickets": None, "tickets_pending": None, "todos": None, "todos_in_progress": None,
            "bookings_active": None, "approvals_pending": None, "equipment": None,
            "licenses": None, "documents_configs": None,
        }
        recent_activity = []

    online_users, presence_summary = _online_users_with_presence(call_media)
    active_emp = int(db.get("active_employees") or 0)
    presence_summary["active_employees"] = active_emp
    presence_summary["online_ratio_pct"] = (
        round((presence_summary["online_count"] / active_emp) * 100.0, 1) if active_emp > 0 else 0.0
    )

    probes = [
        {
            "key": "api",
            "name": "API FastAPI",
            "status": "up" if db_ok else "degraded",
            "latency_ms": 0,
            "detail": f"v2.0.0 · RSS {sys_m.get('proc_rss_mb') or '--'} MB",
        },
        {
            "key": "postgres",
            "name": "PostgreSQL DB",
            "status": "up" if db_ok else "down",
            "latency_ms": db_ms,
            "detail": (
                f"{db_extra.get('connections', '--')} conn · {db_extra.get('size_mb', '--')} MB · cache {db_extra.get('cache_hit_pct', '--')}%"
                if db_ok else "Mất kết nối DB"
            ),
        },
        turn_probe,
        {
            "key": "chat_ws",
            "name": "Chat Realtime WS",
            "status": "up" if _chat_manager() is not None else "down",
            "latency_ms": 0,
            "detail": f"{presence_summary['online_count']} online · {presence_summary['total_sockets']} socket",
        },
    ]

    alerts = _build_alerts(db_ok, db_ms, sys_m, turn_probe, module_counts, call_media)

    now_ts = time.time()
    with _HISTORY_LOCK:
        if now_ts - _LAST_HISTORY_TS >= 2.0:
            _LAST_HISTORY_TS = now_ts
            _METRICS_HISTORY.append({
                "time": datetime.now(timezone.utc).strftime("%H:%M:%S"),
                "cpu_pct": sys_m.get("cpu_pct") or 0,
                "mem_pct": sys_m.get("mem_pct") or 0,
                "db_ms": db_ms or 0,
                "online": presence_summary["online_count"],
                "calls": int((call_media.get("summary") or {}).get("active_calls") or 0),
            })
        history = list(_METRICS_HISTORY)

    uptime_sec = int(now_ts - _START_TIME)
    return {
        "api": {
            "status": "OK" if db_ok else "DEGRADED",
            "app": "GOLDENFARM ICT API",
            "version": "2.0.0",
            "host": sys_m.get("hostname"),
            "service_status": f"CPU {sys_m.get('cpu_pct') or 0}% · RAM {sys_m.get('mem_pct') or 0}%",
            "uptime_sec": uptime_sec,
            "started_at": datetime.fromtimestamp(_START_TIME, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "server_time": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        },
        "db": db,
        "system": sys_m,
        "probes": probes,
        "alerts": alerts,
        "history": history,
        "modules": module_counts,
        "activity": recent_activity,
        "online_users": online_users,
        "presence_summary": presence_summary,
        "call_media": call_media,
    }
