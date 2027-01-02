import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import salary_user as salary, face_attendance


class SalaryUnlockTest(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(salary.router)
        self.client = TestClient(app)
        self.proof = {"images": [str(i) * 120 for i in range(7)], "challenge": "passive"}
        self.record = {"password": "test", "data_json": "{}"}
        for module, name, value in [
            (salary, "verify_token", True),
            (salary, "fetchone", self.record),
            (salary, "_check_pdf_permission", True),
            (face_attendance, "_facecheck_call", {"ok": True, "code": "123", "live": True}),
        ]:
            mock = patch.object(module, name, return_value=value)
            setattr(self, name, mock.start())
            self.addCleanup(mock.stop)

    def request(self, path="verify-and-view", **kwargs):
        return self.client.post("/api/salary/" + path, json={
            "employee_code": "123", "month": "2026-12", **kwargs})

    def test_either_credential(self):
        self.assertEqual(self.request().status_code, 401)
        self.assertEqual(self.request(password="wrong").status_code, 401)
        self.assertEqual(self.request(password="test").status_code, 200)
        self._facecheck_call.assert_not_called()
        self.assertEqual(self.request(**self.proof).status_code, 200)

    def test_passive_capture(self):
        self.assertEqual(self.request(**self.proof).status_code, 200)
        self._facecheck_call.assert_called_once_with(
            "/api/internal/identify", {"code": "123", **self.proof})
        self.assertEqual(self.request(images=["x" * 120] * 7, challenge="passive").status_code, 422)
        self.assertEqual(self.request(images=self.proof["images"][:4], challenge="left").status_code, 422)

    def test_no_password(self):
        for password in (None, "", "  "):
            self.record["password"] = password
            response = self.request()
            self.assertEqual(response.status_code, 401)
            self.assertEqual(response.headers["x-salary-auth"], "face")
            self.assertEqual(self.request(password="test").status_code, 401)
            self.assertEqual(self.request(**self.proof).status_code, 200)

    def test_legacy(self):
        self.fetchone.side_effect = [None, {"basic_salary": 1}, None, {"basic_salary": 1}, None]
        self.assertEqual(self.request().status_code, 401)
        self.assertEqual(self.request(**self.proof).status_code, 200)

    def test_failed_face(self):
        self._facecheck_call.side_effect = [
            {"code": "other", "live": True},
            {"ok": False, "code": "123", "live": True},
            {"code": "123", "live": False},
        ]
        for status in (401, 422, 422):
            self.assertEqual(self.request(**self.proof).status_code, status)
        self.assertEqual(self.request(face_image="x" * 120).status_code, 401)

    def test_session_required(self):
        self.verify_token.return_value = False
        self.assertEqual(self.request(password="test").status_code, 401)
        self.fetchone.assert_not_called()

    @patch.object(salary, "TEMPLATE_PATH")
    def test_pdf(self, template):
        self.record["password"] = ""
        self.assertEqual(self.request("export-pdf").status_code, 401)
        self._check_pdf_permission.return_value = False
        self.assertEqual(self.request("export-pdf", **self.proof).status_code, 403)
