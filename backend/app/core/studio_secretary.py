"""Read-only department deadlines for the Studio secretary."""
from datetime import date, datetime, timedelta, timezone
import re

from .db import fetchall
from .todo_permissions import visible_sql

SECRETARY = "executive-secretary"
VN = timezone(timedelta(hours=7))


def classify(rows, today):
    result = []
    for task in rows:
        if (task.get("source") or "").lower().startswith("uat:") or re.match(
                r"^\s*\[(?:test|uat)\b", task["title"], re.I):
            continue
        if task["status"] in ("done", "completed", "cancelled"):
            continue
        try:
            days = (date.fromisoformat(str(task.get("due_date") or "")) - today).days
        except ValueError:
            days = None
        result.append({**task, "department": (task.get("department") or "").strip() or "Chưa phân phòng",
                       "days": days, "attention": task["status"] == "blocked" or
                       (days is not None and days <= 2)})
    return sorted(result, key=lambda r: (not r["attention"], r["days"] is None, r["days"] or 0, -r["id"]))


def workload(user):
    visibility, params = visible_sql(user, "t")
    rows = fetchall(f"""SELECT t.id, t.title, t.department, t.due_date, t.status,
            t.assignee_name AS owner, 'department' AS source, '' AS detail
        FROM todos t WHERE ({visibility}) AND t.scope='department'
          AND t.status NOT IN ('completed','cancelled')""", params)
    rows += fetchall("""SELECT id,title,department,due_date,status,agent_name AS owner,source,
        CASE WHEN source='secretary' THEN description ELSE blocker END AS detail
        FROM ai_agent_tasks WHERE status <> 'done'""")
    now = datetime.now(VN)
    return {"read_at": now.isoformat(), "tasks": classify(rows, now.date())}
