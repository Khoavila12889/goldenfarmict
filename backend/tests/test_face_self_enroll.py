import json
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import face_attendance as face


class FaceEnrollmentTest(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(face.router)
        self.client = TestClient(app)
        self.images = ["a" * 1200] * 5
        for name, value in {
            "ensure_face_tables": None, "_auth_user": {"user_code": "123"},
            "_emp_info": ("Test", ""), "_has_template": False,
            "_facecheck_call": {"ok": True}, "execute": None,
            "fetchone": {"images": json.dumps(self.images)},
        }.items():
            mock = patch.object(face, name, return_value=value)
            setattr(self, name, mock.start())
            self.addCleanup(mock.stop)

    def enroll(self, **kwargs):
        return self.client.post(face.router.prefix + "/self-enroll",
                                json={"consent": True, "images": self.images, **kwargs})

    def test_immediate_enrollment(self):
        response = self.enroll(code="other")
        self.assertEqual(response.json()["status"], "approved")
        self._facecheck_call.assert_called_once_with("/api/internal/enroll", {
            "code": "123", "name": "Test", "images": self.images,
            "consent": True, "replace": False,
        })

    def test_previous_images(self):
        self.assertEqual(self.enroll(images=None, reuse_previous=True).status_code, 200)
        self.assertEqual(self.fetchone.call_args.args[1], {"c": "123"})
        self.assertEqual(self._facecheck_call.call_args.args[1]["images"], self.images)
        self.execute.assert_called_once()

    def test_invalid_input(self):
        self.assertEqual(self.enroll(consent=False).status_code, 400)
        self.assertEqual(self.enroll(images=self.images[:4]).status_code, 422)
        self.assertEqual(self.enroll(images=["x"] * 5).status_code, 422)
        self._facecheck_call.assert_not_called()

    def test_existing_or_unknown(self):
        self._has_template.side_effect = [True, None]
        self.assertEqual(self.enroll().status_code, 409)
        self.assertEqual(self.enroll().status_code, 502)
        self._facecheck_call.assert_not_called()

    def test_failed_recognition(self):
        self._facecheck_call.return_value = {"ok": False}
        self.assertEqual(self.enroll().status_code, 422)
        self.execute.assert_not_called()

    def test_check_requires_matching_identity_even_with_old_request(self):
        self._facecheck_call.return_value = {"code": "other", "live": True}
        response = self.client.post(face.router.prefix + "/check", headers={"X-GF-Client-Platform": "apk-android"}, json={
            "images": [str(i) * 120 for i in range(7)], "challenge": "passive", "latitude": 10, "longitude": 106})
        self.assertEqual(response.status_code, 403)
        self._facecheck_call.assert_called_once()
        self.fetchone.assert_not_called()
