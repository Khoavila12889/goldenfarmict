#!/usr/bin/env python3
"""p50/p95/p99 endpoint chính từ log HTTP (request_id middleware Đợt C).

Dùng: python3 tools/observability-report.py [logfile] [số dòng cuối]
Log: backend/logs/goldenfarmict.log — dòng: HTTP method=.. path=.. status=.. dur_ms=..
Slow query DB: docker logs goldenfarm-postgres | grep duration  (ngưỡng 200ms,
ALTER DATABASE ... SET log_min_duration_statement=200).
"""
import re, sys, collections, pathlib
path = sys.argv[1] if len(sys.argv) > 1 else "/home/goldenfarmict/backend/logs/goldenfarmict.log"
tail = int(sys.argv[2]) if len(sys.argv) > 2 else 200000
lines = pathlib.Path(path).read_text(errors="ignore").splitlines()[-tail:]
pat = re.compile(r"HTTP method=(\w+) path=(\S+) status=(\d+) dur_ms=([\d.]+)")
groups = collections.defaultdict(list)
def norm(p):
    p = re.sub(r"/[0-9a-f]{8}-[0-9a-f-]{27,}", "/{id}", p)
    p = re.sub(r"/\d+", "/{n}", p)
    return p
for line in lines:
    m = pat.search(line)
    if m:
        groups[f"{m.group(1)} {norm(m.group(2))}"].append(float(m.group(4)))
def pct(vals, q):
    vals = sorted(vals); i = min(len(vals)-1, int(round(q/100*(len(vals)-1))))
    return vals[i]
keys = [k for k in groups if any(x in k for x in
        ("/api/chat/rooms", "/api/chat/contacts", "/api/chat/messages",
         "/search", "/api/chat/online", "/api/chat/pending-call", "/api/chat/ice-servers"))]
print(f"{'endpoint':55} {'n':>6} {'p50':>8} {'p95':>8} {'p99':>8}  (ms)")
for k in sorted(keys or groups, key=lambda k: -len(groups[k])):
    v = groups[k]
    print(f"{k:55} {len(v):6d} {pct(v,50):8.1f} {pct(v,95):8.1f} {pct(v,99):8.1f}")
if not groups:
    print("[CHƯA ĐO ĐƯỢC] chưa có dòng HTTP dur_ms trong log — chờ traffic sau deploy Đợt C")
