import unittest, tempfile, pathlib, sqlite3
import cv2, numpy as np, base64
from app import create_app, FaceEngine, Invalid

class FakeEngine:
    def features(self, data):
        if data=="A": return np.array([1.,0.], dtype=np.float32)
        if data=="B": return np.array([0.,1.], dtype=np.float32)
        raise Invalid("Ảnh lỗi")
class PilotTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.db=pathlib.Path(self.tmp.name)/"test.sqlite"
        self.app=create_app(FakeEngine(),self.db);self.c=self.app.test_client()
        self.h={"X-Pilot-Token":self.c.get("/session").json["token"]}
    def tearDown(self): self.tmp.cleanup()
    def post(self,route,**data): return self.c.post("/api/"+route,json=data,headers=self.h)
    def enroll(self):
        for _ in range(5): self.assertEqual(self.post("enroll",code="QA-1",consent=True,image="A").status_code,200)
    def verify(self, action="in"):
        return self.post("verify",code="QA-1",action=action,image="A").json["confirmation"]
    def test_consent_and_count(self):
        self.assertEqual(self.post("enroll",code="QA-1",consent=False,image="A").status_code,400)
        self.assertEqual(self.post("verify",code="QA-1",action="in",image="A").status_code,400)
        self.enroll(); self.assertEqual(self.post("enroll",code="QA-1",consent=True,image="A").status_code,400)
    def test_wrong_face_refused(self):
        self.enroll()
        self.assertEqual(self.post("verify",code="QA-1",action="in",image="B").status_code,422)
        self.assertEqual(self.c.get("/api/state",headers=self.h).json["history"],[])
    def test_in_out_and_no_duplicates(self):
        self.enroll()
        self.assertEqual(self.post("confirm",confirmation=self.verify("out")).status_code,409)
        t=self.verify();self.assertEqual(self.post("confirm",confirmation=t).status_code,200)
        self.assertEqual(self.post("confirm",confirmation=t).status_code,409)
        self.assertEqual(self.post("confirm",confirmation=self.verify()).status_code,409)
        self.assertEqual(self.post("confirm",confirmation=self.verify("out")).status_code,200)
        self.assertEqual(len(self.c.get("/api/state",headers=self.h).json["history"]),2)
    def test_forget_invalidates_confirmation(self):
        self.enroll();t=self.verify()
        self.assertEqual(self.post("forget",code="QA-1").status_code,200)
        self.assertEqual(self.post("confirm",confirmation=t).status_code,409)
        self.assertEqual(self.post("verify",code="QA-1",action="in",image="A").status_code,400)
    def test_local_access_and_static_assets(self):
        self.assertEqual(self.c.get("/api/state").status_code,403)
        self.assertEqual(self.c.get("/",environ_overrides={"REMOTE_ADDR":"10.1.1.1"}).status_code,403)
        for p in ["/","/style.css","/app.js"]:
            with self.c.get(p) as response: self.assertEqual(response.status_code,200)
    def test_samples_not_persisted(self):
        self.enroll()
        reopened=create_app(FakeEngine(),self.db).test_client()
        self.assertEqual(reopened.get("/api/state",headers={"X-Pilot-Token":reopened.get("/session").json["token"]}).json["counts"],{})
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall(),[("events",)])
    def test_real_models_load_and_refuse_blank(self):
        engine=FaceEngine()
        ok,jpg=cv2.imencode(".jpg",np.zeros((480,640,3),np.uint8))
        self.assertTrue(ok)
        with self.assertRaisesRegex(Invalid,"một khuôn mặt"): engine.features(base64.b64encode(jpg).decode())
if __name__=="__main__": unittest.main()
