#!/usr/bin/env bash
set -uo pipefail
PROJECT=/home/goldenfarmict
CONTROL="$PROJECT/backend/storage/backup-control"
ARCHIVES="$PROJECT/backups/server-auto"
mkdir -p "$CONTROL" "$ARCHIVES"
# backend (nobody/65534) đọc được archive qua mount ro, vẫn không public
chgrp 65534 "$PROJECT/backups" "$ARCHIVES" 2>/dev/null || true
chmod 750 "$PROJECT/backups" "$ARCHIVES" 2>/dev/null || true
for f in "$ARCHIVES"/goldenfarm_server_*.tar.gz; do [ -e "$f" ] && chgrp 65534 "$f" && chmod 640 "$f"; done
[ -f "$PROJECT/backups/server-backup.log" ] && chgrp 65534 "$PROJECT/backups/server-backup.log" && chmod 640 "$PROJECT/backups/server-backup.log"

write_status() {
  python3 - "$CONTROL" <<'PY'
import json, subprocess, sys, pathlib, re
control = pathlib.Path(sys.argv[1])
prev = {}
p = control/"status.json"
if p.exists():
    try: prev = json.loads(p.read_text())
    except Exception: pass
def out(cmd):
    try: return subprocess.run(cmd, capture_output=True, text=True, timeout=10).stdout.strip()
    except Exception: return ""
timer = out(["systemctl","show","goldenfarm-backup.timer","-p","NextElapseUSecRealtime","-p","ActiveState"])
next_run = None; active = None
for line in timer.splitlines():
    if line.startswith("NextElapseUSecRealtime="): next_run = line.split("=",1)[1] or None
    if line.startswith("ActiveState="): active = line.split("=",1)[1]
sched = prev.get("schedule", {"hour":2,"minute":0,"retention_days":14,"enabled":True})
# đọc lịch thật từ override nếu có
try:
    t = pathlib.Path("/etc/systemd/system/goldenfarm-backup.timer.d/override.conf").read_text()
    m = re.search(r"OnCalendar=\*-\*-\* (\d+):(\d+):00", t)
    if m: sched["hour"], sched["minute"] = int(m.group(1)), int(m.group(2))
    s = pathlib.Path("/etc/systemd/system/goldenfarm-backup.service.d/override.conf").read_text()
    m = re.search(r"RETENTION_DAYS=(\d+)", s)
    if m: sched["retention_days"] = int(m.group(1))
except Exception: pass
prev.update({"schedule": sched, "next_run": next_run, "timer_active": active == "active"})
tmp = control/"status.tmp"; tmp.write_text(json.dumps(prev, ensure_ascii=False)); tmp.replace(p)
PY
}

set_field() { # key jsonvalue
  python3 - "$CONTROL" "$1" "$2" <<'PY'
import json, sys, pathlib
control, key, raw = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
p = control/"status.json"; data = {}
if p.exists():
    try: data = json.loads(p.read_text())
    except Exception: pass
data[key] = json.loads(raw)
tmp = control/"status.tmp"; tmp.write_text(json.dumps(data, ensure_ascii=False)); tmp.replace(p)
PY
}

REQ="$CONTROL/request.json"
if [ ! -f "$REQ" ]; then write_status; exit 0; fi
# chống chạy chồng
exec 9>"$CONTROL/watcher.lock"; flock -n 9 || exit 0
ACTION=$(python3 -c "import json;print(json.load(open('$REQ')).get('action',''))" 2>/dev/null || echo "")
FILENAME=$(python3 -c "import json;print(json.load(open('$REQ')).get('filename',''))" 2>/dev/null || echo "")
mv "$REQ" "$CONTROL/request.processing.json"
set_field running true; set_field current_action "\"$ACTION\""
echo "[$(date '+%F %T')] UI yêu cầu: $ACTION $FILENAME" >> "$PROJECT/backups/server-backup.log"
STATUS=ok; ERR=""
case "$ACTION" in
  run)
    if ! systemctl start goldenfarm-backup.service; then STATUS=error; ERR="systemctl start goldenfarm-backup.service thất bại"; fi
    ;;
  schedule)
    H=$(python3 -c "import json;print(int(json.load(open('$CONTROL/request.processing.json'))['hour']))")
    M=$(python3 -c "import json;print(int(json.load(open('$CONTROL/request.processing.json'))['minute']))")
    R=$(python3 -c "import json;print(int(json.load(open('$CONTROL/request.processing.json'))['retention_days']))")
    if [ "$H" -ge 0 ] && [ "$H" -le 23 ] && [ "$M" -ge 0 ] && [ "$M" -le 59 ] && [ "$R" -ge 1 ] && [ "$R" -le 30 ]; then
      mkdir -p /etc/systemd/system/goldenfarm-backup.timer.d /etc/systemd/system/goldenfarm-backup.service.d
      printf '[Timer]\nOnCalendar=\nOnCalendar=*-*-* %02d:%02d:00\n' "$H" "$M" > /etc/systemd/system/goldenfarm-backup.timer.d/override.conf
      printf '[Service]\nEnvironment=RETENTION_DAYS=%d\n' "$R" > /etc/systemd/system/goldenfarm-backup.service.d/override.conf
      systemctl daemon-reload && systemctl restart goldenfarm-backup.timer || { STATUS=error; ERR="Không áp được lịch backup"; }
      set_field schedule "{\"hour\":$H,\"minute\":$M,\"retention_days\":$R,\"enabled\":true}"
    else STATUS=error; ERR="Lịch không hợp lệ"; fi
    ;;
  restore-test)
    if [[ "$FILENAME" =~ ^goldenfarm_server_[0-9]{8}_[0-9]{6}\.tar\.gz$ ]] && [ -f "$ARCHIVES/$FILENAME" ]; then
      RESULT=$(python3 - "$ARCHIVES/$FILENAME" <<'PY'
import json, subprocess, sys, tarfile, tempfile, time, pathlib
archive = sys.argv[1]; result = {"filename": pathlib.Path(archive).name, "at": time.strftime("%Y-%m-%dT%H:%M:%S+07:00"), "ok": False}
container = f"gf-restore-test-{int(time.time())}"
try:
    with tempfile.TemporaryDirectory() as td:
        with tarfile.open(archive, "r:gz") as tf:
            member = next(m for m in tf.getmembers() if m.name.endswith("/postgres.dump"))
            tf.extract(member, td)
            dump = pathlib.Path(td) / member.name
        subprocess.run(["docker","run","-d","--name",container,"-e","POSTGRES_PASSWORD=restore-test-only","postgres:16-alpine"], check=True, capture_output=True, text=True)
        for _ in range(60):
            r = subprocess.run(["docker","exec",container,"pg_isready","-U","postgres"], capture_output=True, text=True)
            if r.returncode == 0: break
            time.sleep(1)
        with open(dump,"rb") as fh:
            r = subprocess.run(["docker","exec","-i",container,"pg_restore","-U","postgres","-d","postgres","--no-owner"], stdin=fh, capture_output=True, text=True)
        q = "select (select count(*) from information_schema.tables where table_schema='public'), (select count(*) from users), (select count(*) from chat_messages), (select count(*) from push_subscriptions)"
        out = subprocess.run(["docker","exec",container,"psql","-U","postgres","-d","postgres","-Atc",q], capture_output=True, text=True, check=True).stdout.strip()
        tables, users, messages, push = [int(x) for x in out.split("|")]
        result.update({"ok": True, "tables": tables, "users": users, "chat_messages": messages, "push_subscriptions": push})
except Exception as e:
    result["error"] = str(e)[:500]
finally:
    subprocess.run(["docker","rm","-f",container], capture_output=True)
print(json.dumps(result, ensure_ascii=False))
PY
)
      set_field last_restore_test "$RESULT"
      echo "[$(date '+%F %T')] Restore thử DB tạm: $RESULT" >> "$PROJECT/backups/server-backup.log"
      echo "$RESULT" | grep -q '"ok": true' || { STATUS=error; ERR="Restore thử thất bại, xem log"; }
    else STATUS=error; ERR="Tên gói backup không hợp lệ"; fi
    ;;
  *) STATUS=error; ERR="Action không hợp lệ";;
esac
rm -f "$CONTROL/request.processing.json"
set_field running false; set_field current_action null
set_field last_run_at "\"$(date '+%Y-%m-%dT%H:%M:%S+07:00')\""
set_field last_status "\"$STATUS\""
if [ -n "$ERR" ]; then set_field last_error "\"$ERR\""; else set_field last_error null; fi
for f in "$ARCHIVES"/goldenfarm_server_*.tar.gz; do [ -e "$f" ] && chgrp 65534 "$f" && chmod 640 "$f"; done
write_status
