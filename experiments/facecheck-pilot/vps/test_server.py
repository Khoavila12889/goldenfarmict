import unittest,tempfile,sqlite3
from pathlib import Path
from datetime import datetime, timezone
import numpy as np
from cryptography.fernet import Fernet
from werkzeug.security import generate_password_hash
from vps.server import create_app
from app import Invalid
class FakeEngine:
    def features(self,data):
        if data not in ("A","B"):raise Invalid("Ảnh lỗi")
        v=np.zeros(128,dtype=np.float32);v[0 if data=="A" else 1]=1.;return v
class Tests(unittest.TestCase):
    def setUp(self):
        self.d=tempfile.TemporaryDirectory();self.db=Path(self.d.name)/"db"
        self.key=Fernet.generate_key();self.admin=generate_password_hash("admin-password-123");self.kiosk=generate_password_hash("kiosk-password-123")
        self.at=datetime(2026,12,26,0,35,tzinfo=timezone.utc)
        self.app=self.make();self.c=self.app.test_client()
    def make(self):return create_app(FakeEngine(),self.db,"s"*40,self.key,self.admin,self.kiosk,secure=False,clock=lambda:self.at)
    def tearDown(self):self.d.cleanup()
    def login(self,r,c=None):
        c=c or self.c;c.get("/login")
        with c.session_transaction() as s:t=s["csrf"]
        p="admin-password-123" if r=="admin" else "kiosk-password-123"
        self.assertEqual(c.post("/login",data={"role":r,"password":p,"csrf":t}).status_code,302)
        return c.get("/api/session").json["csrf"]
    def post(self,route,b,token=None,c=None):
        c=c or self.c
        return c.post("/api/"+route,json=b,headers={"X-CSRF-Token":token} if token else {})
    def enroll(self,t,code="TEST1",replace=False,c=None):
        for i in range(5):
            j=self.post("admin/enroll",dict(code=code,name="Synthetic Example",consent=True,replace=replace,image="A"),t,c)
            self.assertEqual(j.status_code,200);self.assertEqual(j.json["count"],i+1)
    def verify(self,t,image="A",action="auto",c=None):return self.post("candidate",dict(code="TEST1",consent=True,image=image,action=action,score=1),t,c)
    def test_auth_role_csrf(self):
        self.assertEqual(self.c.get("/api/admin/templates").status_code,401)
        k=self.login("kiosk");self.assertEqual(self.c.get("/api/admin/templates").status_code,403)
        self.assertEqual(self.post("candidate",{},None).status_code,403)
        self.assertEqual(self.c.get("/").status_code,200)
    def test_enrollment_requires_consent_and_encrypts(self):
        t=self.login("admin");self.assertEqual(self.post("admin/enroll",dict(code="TEST1",name="Synthetic Example",consent=False,image="A"),t).status_code,400)
        self.enroll(t)
        with sqlite3.connect(self.db) as db:
            blob=db.execute("SELECT cipher FROM templates WHERE code='TEST1'").fetchone()[0]
            self.assertNotIn(b"Synthetic Example",blob);self.assertIn(b"Synthetic Example",Fernet(self.key).decrypt(blob))
        self.assertEqual(self.c.get("/api/admin/templates").json["templates"][0]["name"],"Synthetic Example")
    def test_restart_retains_templates(self):
        t=self.login("admin");self.enroll(t)
        c=self.make().test_client();k=self.login("kiosk",c)
        self.assertEqual(self.verify(k,c=c).status_code,200)
    def test_no_client_score_trust_and_dedup(self):
        t=self.login("admin");self.enroll(t);k=self.login("kiosk")
        self.assertEqual(self.verify(k,image="B").status_code,422)
        j=self.verify(k);self.assertEqual(j.status_code,200);self.assertEqual(j.json["liveness"],"not_verified");self.assertEqual(j.json["review"],"pending")
        self.assertEqual(self.verify(k).status_code,200)
        self.at=datetime(2026,12,26,5,0,tzinfo=timezone.utc);self.assertEqual(self.verify(k).status_code,409)
        self.at=datetime(2026,12,26,9,30,tzinfo=timezone.utc);self.assertEqual(self.verify(k).status_code,200)
        self.at=datetime(2026,12,26,10,10,tzinfo=timezone.utc);self.assertEqual(self.verify(k).status_code,200)
        with sqlite3.connect(self.db) as db:
            a=db.execute("SELECT day,in_at,out_at,status,observations FROM candidates").fetchall()
            self.assertEqual(len(a),1);self.assertEqual(a[0],("2026-12-26","2026-12-26T00:35:00+00:00","2026-12-26T10:10:00+00:00","pending",3))
    def test_replace_and_delete(self):
        t=self.login("admin");self.enroll(t)
        self.assertEqual(self.post("admin/enroll",dict(code="TEST1",name="new",consent=True,image="A"),t).status_code,400)
        self.assertEqual(self.post("admin/forget",{"code":"TEST1"},t).status_code,200)
        self.assertEqual(self.c.get("/api/admin/templates").json["templates"],[])
    def test_out_only_flag_and_review(self):
        t=self.login("admin");self.enroll(t);self.at=datetime(2026,12,26,10,0,tzinfo=timezone.utc)
        k=self.login("kiosk");self.assertEqual(self.verify(k).status_code,200)
        t=self.login("admin");rows=self.c.get("/api/admin/candidates").json["rows"];self.assertEqual(rows[0]["exception"],"Thiếu Vào ca")
        self.assertEqual(self.post("admin/review",dict(code="TEST1",day="2026-12-26",status="approved",note="Không được"),t).status_code,400)
        self.assertEqual(self.post("admin/review",dict(code="TEST1",day="2026-12-26",status="checked_lab",note="Synthetic supervised review"),t).status_code,200)
        self.assertEqual(self.c.get("/api/admin/candidates").json["rows"][0]["status"],"checked_lab")
if __name__=="__main__":unittest.main()
