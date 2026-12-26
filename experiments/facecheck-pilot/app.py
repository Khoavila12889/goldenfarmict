from pathlib import Path
import base64, datetime as dt, os, re, secrets, sqlite3, threading, time, sys, webbrowser
import cv2, numpy as np
from flask import Flask, request, jsonify, send_from_directory, abort
from models import ROOT, MODELS, digest

class Invalid(ValueError): pass

class FaceEngine:
    def __init__(self):
        for name,(_,sha) in MODELS.items():
            p=ROOT/"models"/name
            if not p.is_file() or digest(p)!=sha: raise RuntimeError("Chạy setup để tải model: "+name)
        cv2.setNumThreads(2)
        self.detector=cv2.FaceDetectorYN.create(str(ROOT/"models/face_detection_yunet_2023mar.onnx"),"", (640,480),0.85)
        self.recognizer=cv2.FaceRecognizerSF.create(str(ROOT/"models/face_recognition_sface_2021dec.onnx"),"")
    def features(self,data):
        if not isinstance(data,str) or len(data)>900000: raise Invalid("Ảnh không hợp lệ")
        try:
            raw=base64.b64decode(data,validate=True)
            im=cv2.imdecode(np.frombuffer(raw,np.uint8),cv2.IMREAD_COLOR)
        except Exception: raise Invalid("Không đọc được ảnh")
        if im is None or max(im.shape[:2])>1024: raise Invalid("Ảnh không hợp lệ")
        h,w=im.shape[:2]; self.detector.setInputSize((w,h))
        _,faces=self.detector.detect(im)
        if faces is None or len(faces)!=1: raise Invalid("Cần đúng một khuôn mặt ở trước camera")
        face=faces[0]; x,y,fw,fh=map(float,face[:4])
        if min(fw,fh)<90 or x<0 or y<0 or x+fw>w or y+fh>h: raise Invalid("Hãy đưa mặt lại gần và nằm trọn trong khung")
        feat=self.recognizer.feature(self.recognizer.alignCrop(im,face)).astype(np.float32).flatten()
        norm=np.linalg.norm(feat)
        if not np.isfinite(norm) or norm<=0: raise Invalid("Không lấy được đặc trưng")
        return feat/norm

def create_app(engine,db):
    app=Flask(__name__,static_folder="static")
    app.config.update(MAX_CONTENT_LENGTH=1_000_000,TRUSTED_HOSTS=["localhost","127.0.0.1"])
    secret=secrets.token_urlsafe(32); enrolled={}; pending={}; lock=threading.RLock()
    with sqlite3.connect(db) as c:
        c.execute("CREATE TABLE IF NOT EXISTS events (code TEXT, day TEXT, action TEXT, at TEXT, UNIQUE(code,day,action))")
    @app.before_request
    def local_only():
        if request.remote_addr not in ("127.0.0.1","::1"): abort(403)
        if request.path.startswith("/api/") and request.headers.get("X-Pilot-Token")!=secret: abort(403)
    @app.after_request
    def headers(r):
        r.headers["Cache-Control"]="no-store"
        r.headers["X-Content-Type-Options"]="nosniff"
        r.headers["Content-Security-Policy"]="default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'"
        return r
    def fail(msg,status=400): return jsonify(ok=False,message=msg),status
    def ident(body):
        code=str(body.get("code","")).strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,24}",code): raise Invalid("Mã thử chỉ gồm chữ, số, _ hoặc -")
        return code
    @app.get("/")
    def home():
        return send_from_directory(app.static_folder,"index.html")
    @app.get("/style.css")
    def css(): return send_from_directory(app.static_folder,"style.css")
    @app.get("/app.js")
    def js(): return send_from_directory(app.static_folder,"app.js")
    @app.get("/face-ai.js")
    def face_ai_js(): return send_from_directory(app.static_folder,"face-ai.js")
    @app.get("/schedule.js")
    def schedule_js(): return send_from_directory(app.static_folder,"schedule.js")
    @app.get("/session")
    def session(): return jsonify(token=secret)
    @app.get("/api/state")
    def state():
        with lock,sqlite3.connect(db) as c:
            history=[dict(zip(["code","day","action","at"],row)) for row in c.execute("SELECT code,day,action,at FROM events ORDER BY rowid DESC LIMIT 15")]
            return jsonify(ok=True,counts={k:len(v) for k,v in enrolled.items()},history=history)
    @app.post("/api/enroll")
    def enroll():
        b=request.get_json(silent=True) or {}
        try:
            code=ident(b)
            if b.get("consent") is not True: raise Invalid("Cần đồng ý thử nghiệm tự nguyện")
            with lock:
                items=enrolled.setdefault(code,[])
                if len(items)>=5: raise Invalid("Đã đủ năm mẫu; xóa đăng ký nếu muốn thử lại")
                feat=engine.features(b.get("image"))
                if items and float(np.dot(items[0],feat))<0.45: raise Invalid("Mẫu không nhất quán; thử lại cùng người")
                items.append(feat)
                return jsonify(ok=True,count=len(items),message=f"Đã nhận mẫu {len(items)}/5")
        except Invalid as e: return fail(str(e))
    @app.post("/api/verify")
    def verify():
        b=request.get_json(silent=True) or {}
        try:
            code=ident(b); action=b.get("action")
            if action not in ("in","out"): raise Invalid("Chọn Vào ca hoặc Ra ca")
            with lock:
                if len(enrolled.get(code,[]))!=5: raise Invalid("Cần đủ năm mẫu của mã thử này")
                feat=engine.features(b.get("image"))
                score=max(float(np.dot(f,feat)) for f in enrolled[code])
                if not np.isfinite(score) or score<0.55: return fail("Không đủ chắc chắn. Không ghi chấm công.",422)
                now=time.monotonic()
                for k,p in list(pending.items()):
                    if p[2]<=now: pending.pop(k,None)
                token=secrets.token_urlsafe(24);pending[token]=(code,action,now+30)
                return jsonify(ok=True,confirmation=token,score=round(score,3),message="Khớp mẫu thử. Cần người kiểm thử xác nhận.")
        except Invalid as e: return fail(str(e))
    @app.post("/api/confirm")
    def confirm():
        b=request.get_json(silent=True) or {}
        with lock:
            p=pending.pop(str(b.get("confirmation","")),None)
            if not p or p[2]<=time.monotonic(): return fail("Yêu cầu đã hết hạn hoặc đã dùng",409)
            code,action,_=p; now=dt.datetime.now().astimezone(); day=now.date().isoformat()
            with sqlite3.connect(db) as c:
                if action=="out" and not c.execute("SELECT 1 FROM events WHERE code=? AND day=? AND action='in'",(code,day)).fetchone(): return fail("Chưa có Vào ca hôm nay",409)
                try: c.execute("INSERT INTO events VALUES(?,?,?,?)",(code,day,action,now.isoformat(timespec="seconds")))
                except sqlite3.IntegrityError: return fail("Đã ghi lượt này hôm nay, không ghi trùng",409)
            return jsonify(ok=True,message="Đã lưu bản ghi THỬ NGHIỆM",at=now.isoformat(timespec="seconds"))
    @app.post("/api/forget")
    def forget():
        try: code=ident(request.get_json(silent=True) or {})
        except Invalid as e: return fail(str(e))
        with lock:
            enrolled.pop(code,None)
            for k,p in list(pending.items()):
                if p[0]==code: pending.pop(k,None)
        return jsonify(ok=True,message="Đã xóa mẫu khỏi phiên; lịch sử test còn nguyên")
    return app
if __name__=="__main__":
    folder=Path(os.getenv("LOCALAPPDATA",str(ROOT)))/"GoldenFarmFacePilot"
    folder.mkdir(parents=True,exist_ok=True)
    print("Mở http://127.0.0.1:8765 trong Chrome hoặc Edge. Chỉ dùng mã thử tự nguyện.")
    app=create_app(FaceEngine(),folder/"pilot.sqlite3")
    if "--open" in sys.argv:
        threading.Timer(1.5,lambda:webbrowser.open("http://127.0.0.1:8765")).start()
    app.run(host="127.0.0.1",port=8765,debug=False,use_reloader=False)
