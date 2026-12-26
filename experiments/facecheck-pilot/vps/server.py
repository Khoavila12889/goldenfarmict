"""FaceCheck VPS: supervised attendance pilot, NOT an approved payroll source."""
from pathlib import Path
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from threading import RLock
from secrets import token_urlsafe, compare_digest
import os, json, sqlite3, re, time, sys
import numpy as np
from cryptography.fernet import Fernet, InvalidToken
from flask import Flask, request, session, render_template, jsonify, redirect, url_for, abort
from werkzeug.security import check_password_hash
from werkzeug.middleware.proxy_fix import ProxyFix
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app import FaceEngine, Invalid

ZONE=ZoneInfo("Asia/Ho_Chi_Minh")
CODE=re.compile(r"[A-Za-z0-9_-]{1,24}\Z")
WINDOWS=("06:30","09:00","16:30","19:00")
MAX_SAMPLES=5
def now_utc(): return datetime.now(timezone.utc)
def minutes(s):
    if not re.fullmatch(r"\d{2}:\d{2}",s): raise ValueError("invalid shift time")
    h,m=map(int,s.split(":"))
    if h>23 or m>59: raise ValueError("invalid shift time")
    return h*60+m
def validate_windows(w):
    a,b,c,d=map(minutes,w)
    if not a<=b<c<=d: raise ValueError("shift windows overlap")
    return a,b,c,d
def classify(at,windows):
    a,b,c,d=validate_windows(windows);t=at.astimezone(ZONE);m=t.hour*60+t.minute
    return "in" if a<=m<=b else "out" if c<=m<=d else None
def connect(db):
    c=sqlite3.connect(db,timeout=10);c.row_factory=sqlite3.Row
    c.execute("PRAGMA foreign_keys=ON");c.execute("PRAGMA busy_timeout=10000")
    return c
def init(db):
    with connect(db) as c:
        c.executescript("""PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS templates(code TEXT PRIMARY KEY,cipher BLOB NOT NULL,consent_at TEXT NOT NULL,updated_at TEXT NOT NULL,model TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS candidates(code TEXT NOT NULL,day TEXT NOT NULL,in_at TEXT,out_at TEXT,observations INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'pending',review_note TEXT,reviewed_at TEXT,PRIMARY KEY(code,day));
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,at TEXT NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,code TEXT,detail TEXT NOT NULL);
""")
def stamp(at): return at.astimezone(timezone.utc).isoformat(timespec="seconds")
def audit(c,at,role,action,code,detail):
    c.execute("INSERT INTO audit(at,actor,action,code,detail) VALUES(?,?,?,?,?)",(stamp(at),role,action,code,detail))
def create_app(engine,db,secret,template_key,admin_hash,kiosk_hash,windows=WINDOWS,secure=True,clock=now_utc,hosts=None):
    validate_windows(windows)
    if len(secret)<32: raise ValueError("secret must be >=32 chars")
    if not admin_hash or not kiosk_hash or admin_hash==kiosk_hash: raise ValueError("separate password hashes required")
    cipher=Fernet(template_key);init(db);app=Flask(__name__)
    app.config.update(SECRET_KEY=secret,SESSION_COOKIE_HTTPONLY=True,SESSION_COOKIE_SECURE=secure,SESSION_COOKIE_SAMESITE="Strict",MAX_CONTENT_LENGTH=1_000_000,PERMANENT_SESSION_LIFETIME=3600,TRUSTED_HOSTS=hosts or ["localhost","127.0.0.1"])
    if secure: app.wsgi_app=ProxyFix(app.wsgi_app,x_proto=1)
    lock=RLock();drafts={};attempts={}
    def fail(msg,status=400): return jsonify(ok=False,message=msg),status
    def csrf(): return session.setdefault("csrf",token_urlsafe(32))
    def role(): return session.get("role")
    def code(b):
        s=str(b.get("code","")).strip()
        if not CODE.fullmatch(s): raise Invalid("Mã chỉ gồm chữ, số, _ hoặc - (tối đa 24)")
        return s
    @app.before_request
    def guard():
        if request.path in ("/login","/healthz") or request.path.startswith("/static/"):return
        if not role():
            return fail("Cần đăng nhập",401) if request.path.startswith("/api/") else redirect(url_for("login"))
        if request.method not in ("GET","HEAD","OPTIONS"):
            if not compare_digest(request.headers.get("X-CSRF-Token",""),str(session.get("csrf","-"))):return fail("Phiên không hợp lệ",403)
        if request.path.startswith("/api/admin/") and role()!="admin":return fail("Chỉ quản trị",403)
    @app.after_request
    def security(r):
        r.headers["Cache-Control"]="no-store";r.headers["X-Content-Type-Options"]="nosniff";r.headers["Referrer-Policy"]="no-referrer";r.headers["X-Frame-Options"]="DENY"
        r.headers["Content-Security-Policy"]="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'"
        if secure:r.headers["Strict-Transport-Security"]="max-age=15552000"
        return r
    @app.get("/healthz")
    def health():return jsonify(ok=True,mode="supervised-pilot")
    @app.route("/login",methods=["GET","POST"])
    def login():
        error=None
        if request.method=="POST":
            if not compare_digest(str(request.form.get("csrf","")),csrf()):abort(403)
            ip=request.remote_addr or "unknown";monotonic=time.monotonic()
            with lock:
                recent=[t for t in attempts.get(ip,[]) if monotonic-t<300];attempts[ip]=recent
                if len(recent)>=8:return render_template("login.html",csrf=csrf(),error="Thử lại sau 5 phút"),429
                choice=request.form.get("role");p=request.form.get("password","")
                h=admin_hash if choice=="admin" else kiosk_hash if choice=="kiosk" else ""
                ok=bool(h and len(p)<=256 and check_password_hash(h,p))
                if not ok:recent.append(monotonic);error="Không đúng tài khoản hoặc mật khẩu"
                else:
                    attempts.pop(ip,None);session.clear();session["role"]=choice;session["sid"]=token_urlsafe(24);session.permanent=True;csrf()
                    return redirect(url_for("home"))
        return render_template("login.html",csrf=csrf(),error=error)
    @app.get("/")
    def home():return render_template("index.html",role=role(),csrf=csrf(),windows=windows)
    @app.get("/api/session")
    def info():return jsonify(ok=True,role=role(),csrf=csrf(),windows=windows,mode="supervised-pilot")
    @app.post("/api/logout")
    def logout():
        with lock:drafts.pop(session.get("sid"),None)
        session.clear();return jsonify(ok=True)
    def decode_template(row):
        try:return json.loads(cipher.decrypt(row["cipher"]).decode())
        except (InvalidToken,ValueError,KeyError):raise Invalid("Kho mẫu không đọc được; liên hệ quản trị")
    @app.get("/api/admin/templates")
    def templates():
        with connect(db) as c:
            out=[]
            for r in c.execute("SELECT * FROM templates ORDER BY code"):
                try:payload=decode_template(r);name=payload.get("name","")
                except Invalid:name="[Không đọc được mẫu]"
                out.append({"code":r["code"],"name":name,"updated_at":r["updated_at"],"consent_at":r["consent_at"]})
        return jsonify(ok=True,templates=out)
    @app.post("/api/admin/enroll")
    def enroll():
        b=request.get_json(silent=True) or {}
        try:
            emp=code(b);name=str(b.get("name","")).strip()
            if b.get("consent") is not True:raise Invalid("Chỉ đăng ký sau khi nhân viên đã đồng ý")
            if not name or len(name)>100:raise Invalid("Nhập tên hợp lệ")
            with lock:
                sid=session["sid"];t=time.monotonic()
                for k,d in list(drafts.items()):
                    if d["expiry"]<t:drafts.pop(k)
                d=drafts.get(sid)
                if not d or d["code"]!=emp or d["name"]!=name:
                    with connect(db) as c:
                        exists=c.execute("SELECT 1 FROM templates WHERE code=?",(emp,)).fetchone()
                    if exists and b.get("replace") is not True:raise Invalid("Mã đã có mẫu. Xác nhận thay đúng mã nếu muốn đổi.")
                    d={"code":emp,"name":name,"expiry":t+600,"samples":[],"replace":b.get("replace") is True};drafts[sid]=d
                feature=engine.features(b.get("image"));samples=d["samples"]
                if samples and float(np.dot(samples[0],feature))<.45:raise Invalid("Mẫu không nhất quán; thử cùng người")
                samples.append(feature)
                if len(samples)==MAX_SAMPLES:
                    data={"name":name,"vectors":[v.tolist() for v in samples]}
                    encrypted=cipher.encrypt(json.dumps(data,separators=(",",":"),ensure_ascii=False).encode());at=clock()
                    with connect(db) as c:
                        c.execute("BEGIN IMMEDIATE")
                        if not d["replace"] and c.execute("SELECT 1 FROM templates WHERE code=?",(emp,)).fetchone():
                            drafts.pop(sid,None);raise Invalid("Mã đã được đăng ký trong thời gian xử lý; không ghi đè")
                        c.execute("INSERT INTO templates VALUES(?,?,?,?,?) ON CONFLICT(code) DO UPDATE SET cipher=excluded.cipher,consent_at=excluded.consent_at,updated_at=excluded.updated_at,model=excluded.model",(emp,encrypted,stamp(at),stamp(at),"sface-2021dec-fp32"))
                        audit(c,at,"admin","enroll",emp,"5 samples encrypted; consent attested")
                    drafts.pop(sid,None)
                    return jsonify(ok=True,count=5,message="Đã lưu 5 mẫu mã hóa vào VPS")
                return jsonify(ok=True,count=len(samples),message=f"Đã nhận mẫu {len(samples)}/5")
        except Invalid as e:return fail(str(e))
    @app.post("/api/admin/cancel-enroll")
    def cancel_enroll():
        with lock:drafts.pop(session.get("sid"),None)
        return jsonify(ok=True)
    @app.post("/api/admin/forget")
    def forget():
        try:emp=code(request.get_json(silent=True) or {})
        except Invalid as e:return fail(str(e))
        with lock,connect(db) as c:
            c.execute("DELETE FROM templates WHERE code=?",(emp,));audit(c,clock(),"admin","delete_template",emp,"encrypted template deleted; candidate records retained")
        return jsonify(ok=True,message="Đã xóa mẫu; lịch sử đề xuất vẫn giữ")
    @app.post("/api/candidate")
    def candidate():
        b=request.get_json(silent=True) or {}
        try:
            emp=code(b)
            if b.get("consent") is not True:raise Invalid("Cần xác nhận tham gia thử")
            requested=b.get("action","auto")
            if requested not in ("auto","in","out"):raise Invalid("Thao tác không hợp lệ")
            with lock,connect(db) as c:
                row=c.execute("SELECT * FROM templates WHERE code=?",(emp,)).fetchone()
                if not row:return fail("Không có mẫu cho mã này",404)
                data=decode_template(row);sample=engine.features(b.get("image"))
                score=max(float(np.dot(np.array(v,dtype=np.float32),sample)) for v in data["vectors"])
                if not np.isfinite(score) or score<.55:return fail("Không đủ chắc chắn; không ghi đề xuất",422)
                at=clock();typ=classify(at,windows)
                if not typ or (requested!="auto" and requested!=typ):return fail("Ngoài/không đúng khung giờ. Liên hệ quản trị.",409)
                day=at.astimezone(ZONE).date().isoformat();s=stamp(at)
                c.execute("BEGIN IMMEDIATE")
                old=c.execute("SELECT * FROM candidates WHERE code=? AND day=?",(emp,day)).fetchone()
                if old and old["status"]!="pending":return fail("Ngày này đã được xử lý, liên hệ quản trị",409)
                if old and typ=="in" and old["in_at"]:
                    return jsonify(ok=True,score=round(score,3),message="Đã có giờ vào đầu tiên; không ghi trùng",liveness="not_verified")
                if old and typ=="out" and old["out_at"] and s<=old["out_at"]:
                    return jsonify(ok=True,score=round(score,3),message="Đã có giờ ra gần nhất",liveness="not_verified")
                c.execute("INSERT INTO candidates(code,day) VALUES(?,?) ON CONFLICT(code,day) DO NOTHING",(emp,day))
                col="in_at" if typ=="in" else "out_at"
                c.execute(f"UPDATE candidates SET {col}=?,observations=observations+1 WHERE code=? AND day=?",(s,emp,day))
                audit(c,at,role(),"candidate_"+typ,emp,"server matched; liveness not verified; candidate only")
                return jsonify(ok=True,score=round(score,3),message="Đã lưu đề xuất thử "+("Vào ca" if typ=="in" else "Ra ca"),liveness="not_verified",review="pending",day=day)
        except Invalid as e:return fail(str(e))
    @app.get("/api/admin/candidates")
    def candidates():
        with connect(db) as c:rows=[dict(r) for r in c.execute("SELECT * FROM candidates ORDER BY day DESC,code LIMIT 200")]
        for r in rows:r["exception"]="Thiếu Vào ca" if r["out_at"] and not r["in_at"] else ("Thiếu Ra ca" if r["in_at"] and not r["out_at"] else "")
        return jsonify(ok=True,rows=rows)
    @app.post("/api/admin/review")
    def review():
        b=request.get_json(silent=True) or {}
        try:emp=code(b)
        except Invalid as e:return fail(str(e))
        day=str(b.get("day",""));note=str(b.get("note","")).strip();status=b.get("status")
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}",day) or status not in ("checked_lab","rejected") or not 5<=len(note)<=500:return fail("Cần ngày, trạng thái và lý do đối chiếu")
        with connect(db) as c:
            r=c.execute("UPDATE candidates SET status=?,review_note=?,reviewed_at=? WHERE code=? AND day=? AND status='pending'",(status,note,stamp(clock()),emp,day))
            if r.rowcount!=1:return fail("Không có hoặc đã xử lý",409)
            audit(c,clock(),"admin",status,emp,"manual lab review; NOT payroll approval")
        return jsonify(ok=True,message="Đã ghi đối chiếu lab, không chốt lương")
    return app
def from_env():
    for k in ("FACE_SECRET_KEY","FACE_TEMPLATE_KEY","FACE_ADMIN_HASH","FACE_KIOSK_HASH","FACE_HOSTS"):
        if not os.environ.get(k):raise RuntimeError("Missing "+k)
    path=Path(os.getenv("FACE_DB","/data/facecheck.sqlite3"));path.parent.mkdir(parents=True,exist_ok=True)
    return create_app(FaceEngine(),path,os.environ["FACE_SECRET_KEY"],os.environ["FACE_TEMPLATE_KEY"].encode(),os.environ["FACE_ADMIN_HASH"],os.environ["FACE_KIOSK_HASH"],tuple(os.getenv("FACE_WINDOWS",",".join(WINDOWS)).split(",")),hosts=os.environ["FACE_HOSTS"].split(","))
