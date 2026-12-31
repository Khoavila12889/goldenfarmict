"""
GOLDENFARM ICT Management - Backend API (FastAPI)
Run: uvicorn main:app --host 127.0.0.1 --port 8080 --reload
"""
import asyncio
import json
import logging
import os
from datetime import datetime
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse

from sqlalchemy import text
from app.core.logging_config import configure_logging, set_request_id, get_request_id

# Cấu hình root logger trước khi import router để log của mọi module
# (kể cả các module dùng logging.info/error trực tiếp) vào cùng file.
LOG_FILE = configure_logging()
logger = logging.getLogger(__name__)

from app.core.auth import hash_password, verify_session
from app.core.db import fetchone
from app.core.todo_permissions import can_view
from app.core import events
from app.routers import family_call, auth, employees, equipment, tickets, bookings, dashboard, licenses, software, approvals, business_trips, departments, salary_slips, salary_user, documents, todos, comments, attachments, monitor, shares, chat, forum, formulas, module_backups, server_backup, craft, orders, mail, reports, wa_records, zalo_records, attendance, gps_attendance, face_attendance, attendance_work, ncud, push, devices, app_update, diacraft, feedback, bot_demo, app_settings, public_best_sellers, document_index, ai_business_studio, scan_documents, satellite_trust

app = FastAPI(title="GOLDENFARM ICT API", version="1.0.0")


@app.middleware("http")
async def observability_middleware(request: Request, call_next):
    """request_id xuyên HTTP -> log/push + đo latency endpoint (p95 từ log).

    Không log query string (tránh token), không log body.
    """
    import time as _time
    rid = set_request_id(request.headers.get("x-request-id"))
    started = _time.perf_counter()
    response = await call_next(request)
    dur_ms = (_time.perf_counter() - started) * 1000.0
    response.headers["X-Request-ID"] = rid
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
    if request.url.path not in ("/api/events", "/api/health"):
        logger.info(
            "HTTP method=%s path=%s status=%s dur_ms=%.1f",
            request.method, request.url.path, response.status_code, dur_ms,
        )
    return response

_CORS_ORIGINS = os.environ.get(
    'CORS_ORIGINS',
    'http://localhost:5173,http://127.0.0.1:5173,http://localhost,http://127.0.0.1,capacitor://localhost,https://localhost'
).split(',')
app.add_middleware(
    CORSMiddleware,
    allow_origins=_CORS_ORIGINS,
    allow_origin_regex=r".*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(family_call.router)
app.include_router(diacraft.router)
app.include_router(employees.router)
app.include_router(equipment.router)
app.include_router(tickets.router)
app.include_router(bookings.router)
app.include_router(dashboard.router)
app.include_router(licenses.router)
app.include_router(software.router)
app.include_router(approvals.router)
app.include_router(business_trips.router)
app.include_router(departments.router)
app.include_router(salary_slips.router)
app.include_router(salary_user.router)
app.include_router(documents.router)
app.include_router(document_index.router)
app.include_router(craft.router)
app.include_router(shares.router)
app.include_router(todos.router)
app.include_router(comments.router)
app.include_router(attachments.router)
app.include_router(monitor.router)
app.include_router(chat.router)
app.include_router(forum.router)
app.include_router(formulas.router)
app.include_router(module_backups.router)
app.include_router(server_backup.router)
app.include_router(orders.router)
app.include_router(mail.router)
app.include_router(reports.router)
app.include_router(wa_records.router)
app.include_router(zalo_records.router)
app.include_router(attendance.router)
app.include_router(gps_attendance.router)
app.include_router(face_attendance.router)
app.include_router(attendance_work.router)
app.include_router(ncud.router)
app.include_router(push.router)
app.include_router(devices.router)
app.include_router(app_update.router)
app.include_router(feedback.router)
app.include_router(bot_demo.router)
app.include_router(app_settings.router)
app.include_router(public_best_sellers.router)
app.include_router(ai_business_studio.router)
app.include_router(scan_documents.router)
app.include_router(satellite_trust.router)


@app.on_event("startup")
async def on_startup():
    logger.info("Backend startup; application log: %s", LOG_FILE)
    events.init(asyncio.get_event_loop())

    # Chat realtime runtime: heartbeat, persist queue, Redis bridge (optional)
    from app.routers.chat import start_chat_runtime
    await start_chat_runtime()
    from app.routers.family_call import start_family_runtime
    await start_family_runtime()

    # Job nen chi chay o 1 worker (leader flock trong container) khi uvicorn 2 workers.
    import fcntl
    _leader_file = open("/tmp/goldenfarm-background.lock", "w")
    try:
        fcntl.flock(_leader_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        _is_leader = True
    except BlockingIOError:
        _is_leader = False
    app.state.background_leader = _is_leader
    app.state._leader_file = _leader_file
    logger.info("Background leader=%s", _is_leader)
    if _is_leader:
        from app.routers.mail import start_mail_runtime
        await start_mail_runtime()
        from app.services.module_backup_service import start_backup_scheduler
        await start_backup_scheduler()

    from app.models import Base
    from app.core.session import engine, SessionLocal

    # Create all tables via ORM (PostgreSQL)
    Base.metadata.create_all(bind=engine, checkfirst=True)

    # Ensure GPS attendance tables exist (needed by attendance UNION query)
    try:
        gps_attendance.ensure_gps_tables()
    except Exception as e:
        print(f"  → ensure gps_attendance tables: {e}")

    # Ensure bảng công/ca làm việc (att_*) + seed HC/CA1/CA2/CA3
    if getattr(app.state, "background_leader", True):
        try:
            document_index.start_index_runtime()
        except Exception as e:
            print(f"  → document ai index runtime: {e}")

    try:
        attendance_work.ensure_work_tables()
    except Exception as e:
        print(f"  → ensure attendance_work tables: {e}")

    # Ensure unique constraints exist for permission tables (needed for ON CONFLICT upsert)
    _ensure_permission_constraints(engine)

    # Seed quyền mặc định cho admin + trưởng phòng (thông báo, reset mật khẩu, ...)
    try:
        from app.routers.auth import seed_default_role_permissions
        seed_default_role_permissions()
    except Exception as e:
        print(f"  → seed default role permissions: {e}")

    # Add missing columns for existing tables (before ORM queries)
    with SessionLocal() as sess:
        try:
            sess.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_first_login BOOLEAN DEFAULT TRUE"))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → users.is_first_login migration: {e}")

    # todos.completed_at — mốc thời gian phục vụ KPI deadline; nullable để tương thích task cũ.
    with SessionLocal() as sess:
        try:
            sess.execute(text("ALTER TABLE todos ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP NULL"))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → todos.completed_at migration: {e}")

    # employees.start_date — ngày vào làm (tách khỏi handover_date ngày bàn giao thiết bị)
    with SessionLocal() as sess:
        try:
            sess.execute(text("ALTER TABLE employees ADD COLUMN IF NOT EXISTS start_date TEXT DEFAULT ''"))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → employees.start_date migration: {e}")

    # users.username — tên đăng nhập dễ nhớ (login bằng username hoặc mã NV)
    with SessionLocal() as sess:
        try:
            sess.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT DEFAULT ''"))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → users.username migration: {e}")

    # users.is_locked — cách ly tài khoản nhân viên đã nghỉ việc (chặn đăng nhập/token cũ).
    with SessionLocal() as sess:
        try:
            sess.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_locked BOOLEAN DEFAULT FALSE"))
            sess.execute(text("""
                UPDATE users u
                SET is_locked = EXISTS (
                    SELECT 1 FROM employees e
                    WHERE e.employee_code = u.employee_code AND e.status = 'resigned'
                )
            """))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → users.is_locked migration: {e}")

    # licenses.employee_id — gán user trực tiếp cho license (không bắt buộc qua thiết bị)
    with SessionLocal() as sess:
        try:
            sess.execute(text("ALTER TABLE licenses ADD COLUMN IF NOT EXISTS employee_id INTEGER"))
            # Cho phép key gán theo user chưa có thiết bị (quan hệ chuẩn: user -> thiết bị -> key)
            sess.execute(text("ALTER TABLE licenses ALTER COLUMN equipment_id DROP NOT NULL"))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → licenses.employee_id migration: {e}")
        try:
            sess.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username ON users (username) WHERE username <> ''"))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → users.username unique index: {e}")

    # document_shares.item_type — distinguishes file vs folder shares
    with SessionLocal() as sess:
        try:
            sess.execute(text(
                "ALTER TABLE document_shares "
                "ADD COLUMN IF NOT EXISTS item_type VARCHAR(20) NOT NULL DEFAULT 'file'"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → document_shares.item_type migration: {e}")

    # document_shares.permissions — comma list: view,download,edit
    # (edit only ever granted for internal ALL/DEPT shares).
    with SessionLocal() as sess:
        try:
            sess.execute(text(
                "ALTER TABLE document_shares "
                "ADD COLUMN IF NOT EXISTS permissions VARCHAR(100) NOT NULL DEFAULT 'view,download'"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → document_shares.permissions migration: {e}")

    # document_shares.employee_code — comma list of employee codes for USER shares
    with SessionLocal() as sess:
        try:
            sess.execute(text(
                "ALTER TABLE document_shares "
                "ADD COLUMN IF NOT EXISTS employee_code TEXT DEFAULT ''"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → document_shares.employee_code migration: {e}")

    # chat_messages.attachment_* — metadata file đính kèm (ảnh / pdf / xlsx)
    with SessionLocal() as sess:
        try:
            sess.execute(text(
                "ALTER TABLE chat_messages "
                "ADD COLUMN IF NOT EXISTS attachment_name TEXT DEFAULT ''"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → chat_messages.attachment_name migration: {e}")
        try:
            sess.execute(text(
                "ALTER TABLE chat_messages "
                "ADD COLUMN IF NOT EXISTS attachment_type VARCHAR(20) DEFAULT ''"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → chat_messages.attachment_type migration: {e}")
        try:
            sess.execute(text(
                "ALTER TABLE chat_messages "
                "ADD COLUMN IF NOT EXISTS attachment_size BIGINT DEFAULT NULL"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → chat_messages.attachment_size migration: {e}")
        try:
            sess.execute(text(
                "ALTER TABLE chat_messages "
                "ADD COLUMN IF NOT EXISTS is_pinned INTEGER DEFAULT 0"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → chat_messages.is_pinned migration: {e}")
        try:
            sess.execute(text(
                "ALTER TABLE chat_messages "
                "ADD COLUMN IF NOT EXISTS pinned_by VARCHAR(50) DEFAULT NULL"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → chat_messages.pinned_by migration: {e}")
        try:
            sess.execute(text(
                "ALTER TABLE chat_messages "
                "ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMP DEFAULT NULL"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → chat_messages.pinned_at migration: {e}")

        # Lịch sử theo phòng + backup theo khoảng ngày vẫn nhanh khi bảng lớn.
        try:
            sess.execute(text(
                "CREATE INDEX IF NOT EXISTS idx_chat_messages_room_created "
                "ON chat_messages (room_id, created_at)"
            ))
            sess.execute(text(
                "CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at "
                "ON chat_messages (created_at)"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → chat_messages archive indexes migration: {e}")

    # forum_posts.attachment_* — file đính kèm trong thông báo (ảnh / pdf / url)
    with SessionLocal() as sess:
        try:
            sess.execute(text(
                "ALTER TABLE forum_posts "
                "ADD COLUMN IF NOT EXISTS attachment_url TEXT DEFAULT ''"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → forum_posts.attachment_url migration: {e}")
        try:
            sess.execute(text(
                "ALTER TABLE forum_posts "
                "ADD COLUMN IF NOT EXISTS attachment_name TEXT DEFAULT ''"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → forum_posts.attachment_name migration: {e}")
        try:
            sess.execute(text(
                "ALTER TABLE forum_posts "
                "ADD COLUMN IF NOT EXISTS attachment_type VARCHAR(20) DEFAULT ''"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → forum_posts.attachment_type migration: {e}")
        try:
            sess.execute(text(
                "ALTER TABLE forum_posts "
                "ADD COLUMN IF NOT EXISTS attachment_size BIGINT DEFAULT 0"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → forum_posts.attachment_size migration: {e}")

    # chat_rooms.department — phòng chat phòng ban (type='department')
    with SessionLocal() as sess:
        try:
            sess.execute(text(
                "ALTER TABLE chat_rooms "
                "ADD COLUMN IF NOT EXISTS department VARCHAR(255) DEFAULT NULL"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → chat_rooms.department migration: {e}")
        try:
            sess.execute(text(
                "ALTER TABLE chat_rooms "
                "ADD COLUMN IF NOT EXISTS owner_code VARCHAR(50) DEFAULT NULL"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → chat_rooms.owner_code migration: {e}")

    # business_trips.approval_request_id — liên kết đơn nghỉ phép/công tác đã duyệt
    # với bản ghi trên lịch (cần cho _materialize_trip_from_request).
    with SessionLocal() as sess:
        try:
            sess.execute(text(
                "ALTER TABLE business_trips "
                "ADD COLUMN IF NOT EXISTS approval_request_id INTEGER DEFAULT 0"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → business_trips.approval_request_id migration: {e}")
        try:
            sess.execute(text(
                "ALTER TABLE business_trips "
                "ADD COLUMN IF NOT EXISTS type TEXT DEFAULT 'business_trip'"
            ))
            sess.commit()
        except Exception as e:
            sess.rollback()
            print(f"  → business_trips.type migration: {e}")

    # Formula Recipes Module - Tạo bảng công thức sản xuất
    # Tables: formula_recipes, formula_print_logs
    with SessionLocal() as sess:
        try:
            # Bảng formula_recipes sẽ được tạo tự động qua ORM
            # Nhưng đảm bảo indexes được tạo
            sess.execute(text("""
                CREATE INDEX IF NOT EXISTS idx_formula_recipe_code 
                ON formula_recipes (recipe_code)
            """))
            sess.execute(text("""
                CREATE INDEX IF NOT EXISTS idx_formula_recipe_name 
                ON formula_recipes (recipe_name)
            """))
            sess.execute(text("""
                CREATE INDEX IF NOT EXISTS idx_formula_is_active 
                ON formula_recipes (is_active)
            """))
            sess.commit()
            print("  ✓ Formula recipes indexes created")
        except Exception as e:
            sess.rollback()
            print(f"  → formula_recipes indexes migration: {e}")
        
        try:
            # Index cho print logs
            sess.execute(text("""
                CREATE INDEX IF NOT EXISTS idx_formula_print_recipe_id 
                ON formula_print_logs (recipe_id)
            """))
            sess.execute(text("""
                CREATE INDEX IF NOT EXISTS idx_formula_print_user 
                ON formula_print_logs (printed_by)
            """))
            sess.commit()
            print("  ✓ Formula print logs indexes created")
        except Exception as e:
            sess.rollback()
            print(f"  → formula_print_logs indexes migration: {e}")

    # Seed default admin user if not exists
    session = SessionLocal()
    try:
        from app.models import User
        existing = session.query(User).filter(User.employee_code == 'admin').count()
        if existing == 0:
            session.add(User(
                employee_code='admin',
                password_hash=hash_password('admin'),
                role='admin',
                is_first_login=False,
                created_at=datetime.utcnow().isoformat()
            ))
            session.commit()
            
        # Also seed administrator user
        existing = session.query(User).filter(User.employee_code == 'administrator').count()
        if existing == 0:
            session.add(User(
                employee_code='administrator',
                password_hash=hash_password('administrator'),
                role='admin',
                is_first_login=False,
                created_at=datetime.utcnow().isoformat()
            ))
            session.commit()
    finally:
        session.close()

    # Fix existing storage_config rows where is_active is NULL
    try:
        with SessionLocal() as s:
            s.execute(text(
                "UPDATE storage_config SET is_active = TRUE WHERE is_active IS NULL"
            ))
            s.commit()
    except Exception as e:
        print(f"  → storage_config is_active migration: {e}")


def _ensure_permission_constraints(engine):
    from sqlalchemy import text
    from app.core.session import SessionLocal
    constraints = [
        ("user_permissions", "uq_user_perm", "employee_code, module"),
        ("role_permissions", "uq_role_perm", "role, module"),
        ("department_permissions", "uq_dept_perm", "department, module"),
    ]
    sess = SessionLocal()
    try:
        for table, cname, cols in constraints:
            try:
                sess.execute(text(f"""
                    DO $$ BEGIN
                        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '{cname}') THEN
                            ALTER TABLE {table} ADD CONSTRAINT {cname} UNIQUE ({cols});
                        END IF;
                    END $$;
                """))
                sess.commit()
            except Exception as e:
                sess.rollback()
                print(f"  → Constraint {cname} on {table}: {e}")
    finally:
        sess.close()


@app.on_event("shutdown")
async def on_shutdown():
    from app.services.module_backup_service import stop_backup_scheduler
    try:
        await stop_backup_scheduler()
    except Exception as e:
        print(f"  → backup scheduler shutdown: {e}")
    from app.routers.mail import stop_mail_runtime
    try:
        await stop_mail_runtime()
    except Exception as e:
        print(f"  → mail runtime shutdown: {e}")
    from app.routers.family_call import stop_family_runtime
    try:
        await stop_family_runtime()
    except Exception as e:
        print(f"  family runtime shutdown: {e}")
    from app.routers.chat import stop_chat_runtime
    try:
        await stop_chat_runtime()
    except Exception as e:
        print(f"  → chat runtime shutdown: {e}")
    from app.core.session import engine
    engine.dispose()


@app.get("/api/events")
async def global_sse(request: Request):
    params = request.query_params
    user = verify_session(
        params.get("user_code"), params.get("user_role"), None, params.get("token")
    )

    async def stream():
        try:
            # Send initial connection message
            yield "event: connected\ndata: {\"status\":\"connected\"}\n\n"
            
            async for msg in events.event_generator():
                if await request.is_disconnected():
                    break
                event_name = next((line[7:] for line in msg.splitlines() if line.startswith("event: ")), "")
                if event_name in {"todo_created", "todo_updated", "todo_deleted", "comment_added", "attachment_added", "attachment_deleted"}:
                    try:
                        data_line = next(line[6:] for line in msg.splitlines() if line.startswith("data: "))
                        payload = json.loads(data_line)
                        todo_id = payload.get("todo_id") or payload.get("id")
                        todo = fetchone("SELECT * FROM todos WHERE id = :id", {"id": todo_id}) if todo_id else None
                        if todo:
                            if not can_view(user, dict(todo)):
                                continue
                        elif event_name == "todo_deleted" and not can_view(user, payload):
                            continue
                        elif event_name != "todo_deleted":
                            continue
                    except (StopIteration, ValueError, TypeError):
                        continue
                yield msg
                
                # Send heartbeat every few messages to keep connection alive
                await asyncio.sleep(0.01)
        except asyncio.CancelledError:
            pass
        except Exception as e:
            print(f"SSE error: {e}")
            pass

    return StreamingResponse(
        stream(), 
        media_type="text/event-stream", 
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
            "Access-Control-Allow-Origin": "*",
        }
    )


@app.get("/api/health")
def health():
    return {"status": "ok", "app": "GOLDENFARM ICT API", "version": "1.0.0"}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
