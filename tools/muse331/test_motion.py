import unittest

import cv2
import numpy as np
from facecheck_motion import identify, Denied
from satellite_motion import verify_session_face


class Motion(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.data = dict(code="TEST", images=[str(i)*120 for i in range(7)], challenge="passive")
        self.features = [[1, 0]]*7
        self.rows = [[8, 6, 144, 150, 48, 56, 112, 56, 80, 84, 56, 110, 104, 110, .99] for _ in range(7)]
        self.frames = []
        for i in range(7):
            f = np.full((160, 160, 3), 155, np.uint8)
            for x in (48, 112):
                cv2.ellipse(f, (x, 56), (13, 6), 0, 0, 360, (225,)*3, -1)
                cv2.circle(f, (x, 56), 5, (20,)*3, -1)
            cv2.line(f, (56, 110), (104, 110), (85,)*3, 2)
            f[0, 0] = i
            self.frames.append(f)
        self.opts = dict(deleted_codes=set(), decode=lambda s: self.frames[int(s[0])],
                         detect=lambda f: [self.rows[f[0, 0, 0]]],
                         embed=lambda f, r: self.features[f[0, 0, 0]],
                         lookup=lambda c: ({"code": c}, [[1, 0]]),
                         legacy=lambda c, s: self.calls.append((c, s)) or {"code": c, "ok": True})

    def check(self):
        return identify(self.data, **self.opts)

    def reject(self, status=422):
        with self.assertRaises(Denied) as e:
            self.check()
        self.assertEqual(e.exception.status, status)
        self.assertFalse(self.calls)

    def blink(self):
        self.frames[3][45:68] = 155
        for x in (48, 112):
            cv2.line(self.frames[3], (x-12, 56), (x+12, 56), (60,)*3, 1)

    def test_static(self):
        self.reject()

    def test_static_noise(self):
        rng = np.random.default_rng(331)
        for i, f in enumerate(self.frames):
            f[1:] = np.clip(f[1:] + rng.normal(i, 3, f[1:].shape), 0, 255)
            self.rows[i][8] += i % 3
        self.reject()

    def test_landmark_jitter(self):
        for i, row in enumerate(self.rows):
            row[4] += i % 3
            row[6] += i % 3
        self.reject()

    def test_duplicate(self):
        self.blink()
        self.data["images"][2] = self.data["images"][1]
        self.reject()
        self.data["images"][2] += "x"
        self.reject()

    def test_blink(self):
        self.blink()
        self.assertTrue(self.check()["live"])

    def test_micro(self):
        del self.data["challenge"]
        for i in (2, 3, 4):
            self.rows[i][8] += 2
            f = self.frames[i]
            for x in (48, 112):
                cv2.ellipse(f, (x, 56), (13, 6), 0, 0, 360, (225,)*3, -1)
                cv2.circle(f, (x+2, 56), 5, (20,)*3, -1)
        self.assertTrue(self.check()["live"])

    def test_swapped_person(self):
        self.blink()
        self.opts["lookup"] = lambda c: None
        self.features[1] = [0, 1]
        self.reject()

    def test_best_threshold(self):
        self.blink()
        self.features = [[.54, .842]]*7
        self.reject()
        self.features[0] = [1, 0]
        self.assertTrue(self.check()["live"])
        self.features[6] = [.4, .92]
        self.reject()

    def test_legacy(self):
        self.opts["lookup"] = lambda c: None
        self.reject()
        self.blink()
        self.frames[0][1:] = cv2.GaussianBlur(self.frames[0], (9, 9), 2)[1:]
        self.assertTrue(self.check()["live"])
        self.assertEqual(self.calls, [("TEST", "1"*120)])

    def test_deleted(self):
        self.data["images"] = []
        self.opts["deleted_codes"].add("CUSTOM")
        for code in ["10135", "khoa", "10474", "CUSTOM"]:
            self.data["code"] = code
            self.reject(404)

    def test_satellite(self):
        self.blink()
        def post(payload):
            self.assertEqual(payload, self.data)
            return 200, self.check()
        self.assertEqual(verify_session_face(dict(self.data, code="OTHER"), "TEST", post)[1], 200)
        for status in (404, 422):
            self.assertEqual(verify_session_face(self.data, "TEST", lambda p: (status, {}))[1], status)
        for ident, status in [({"code": "TEST"}, 422), ({"code": "OTHER", "ok": True, "live": True}, 403)]:
            self.assertEqual(verify_session_face(self.data, "TEST", lambda p: (200, ident))[1], status)
