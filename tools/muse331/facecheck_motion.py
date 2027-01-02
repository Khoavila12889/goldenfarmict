"""FaceCheck identify, after existing internal auth. No writes or logging."""
import math
import hashlib

import cv2
import numpy as np

MESSAGE = "Chưa thấy người thật. Giữ mặt trong khung rồi thử lại."


class Denied(Exception):
    def __init__(self, status=422, message=MESSAGE):
        super().__init__(message)
        self.status = status


def sample(frame, row):
    # YuNet xywh, eyes, nose, mouth corners. Remove roll, scale and translation.
    box = np.asarray(row[:4], dtype=float)
    points = np.asarray(row[4:14], dtype=float).reshape(5, 2)
    if not np.isfinite(points).all() or not np.isfinite(box).all() or min(box[2:]) < 64:
        raise Denied()
    a, b = sorted(points[:2], key=lambda p: p[0])
    dx, dy = b - a
    if dx < 24 or abs(dy) > dx * .6:
        raise Denied()
    rotate = np.array([[dx, dy], [-dy, dx]]) / (dx*dx + dy*dy)
    origin = (a+b)/2
    nose, left, right = (points[2:] - origin) @ rotate.T
    mouth = (left+right)/2
    if abs(nose[0]) > .65 or not 0 < nose[1] < mouth[1] < 1.8:
        raise Denied()
    transform = np.column_stack((64*rotate, [80, 56] - 64*rotate @ origin))
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    face = cv2.warpAffine(gray, transform, (160, 160), borderMode=cv2.BORDER_REPLICATE)
    sharp = cv2.Laplacian(face[35:127, 24:136], cv2.CV_32F).var()
    smooth = cv2.GaussianBlur(face, (5, 5), 1.2).astype(np.float32)
    pose = np.r_[nose, nose-mouth, np.linalg.norm(left-right)]
    return box, pose, smooth, sharp


def eye_change(face, ref, x):
    # Fit residual translation before counting eyelid/iris changes. Landmark
    # jitter on a motionless photograph can otherwise look like a blink.
    patch = ref[46:66, x-17:x+17]
    area = face[41:71, x-22:x+22]
    scores = cv2.matchTemplate(area, patch, cv2.TM_CCOEFF_NORMED)
    u, v = cv2.minMaxLoc(scores)[3]
    delta = area[v:v+20, u:u+34] - patch
    return np.abs(delta - np.median(delta)).mean()


def verify_motion(frames, rows):
    samples = [sample(f, r) for f, r in zip(frames, rows)]
    base = samples[0][0]
    evidence = 0
    blink = False
    for i, (box, pose, face, _) in enumerate(samples):
        ratio = box[2:] / base[2:]
        drift = (box[:2] + box[2:]/2 - base[:2] - base[2:]/2) / base[2:]
        if max(abs(drift)) > .42 or min(ratio) < .65 or max(ratio) > 1.55:
            raise Denied()
        for _, earlier, ref, _ in samples[:i]:
            # Discount global illumination changes and camera noise on cheeks.
            delta = face - ref
            diff = np.abs(delta - np.median(delta[35:128, 24:136]))
            noise = np.mean([diff[75:99, x-13:x+13].mean() for x in (42, 118)])
            eyes = [eye_change(face, ref, x) for x in (48, 112)]
            if min(eyes) > max(8, 2.2*noise + 3):
                blink = True
            # Require local appearance change as well as landmark displacement.
            shift = np.max(abs(pose-earlier))
            if shift >= .023 and max(eyes) > max(4, 1.65*noise + 2):
                evidence += 1
                break
    if not blink and evidence < 2:
        raise Denied()
    return max(range(len(samples)), key=lambda i: samples[i][3])


def cosine(a, b):
    if len(a) != len(b):
        raise Denied()
    norm = math.sqrt(sum(x*x for x in a)*sum(y*y for y in b))
    if not math.isfinite(norm) or not norm:
        raise Denied()
    score = sum(x*y for x, y in zip(a,b))/norm
    if not math.isfinite(score):
        raise Denied()
    return score


def identify(data, *, deleted_codes, decode, detect, embed, lookup, legacy, threshold=.55):
    code = str(data.get("code") or "").strip().upper()
    if not code or code in deleted_codes or code in {"10135", "KHOA", "10474"}:
        raise Denied(404, "Không có dữ liệu xác thực.")
    images = data.get("images")
    if (data.get("challenge", "passive") != "passive" or not isinstance(images, list)
            or len(images) != 7 or any(not isinstance(s,str) or not 100 <= len(s) <= 900000 for s in images)
            or len(set(images)) != 7):
        raise Denied()
    frames, rows, seen = [], [], set()
    for encoded in images:
        frame = decode(encoded)
        if frame is None or (frames and frames[0].shape != frame.shape):
            raise Denied()
        digest = hashlib.sha256(frame.tobytes()).digest()
        if digest in seen:
            raise Denied()
        seen.add(digest)
        faces = detect(frame)
        if faces is None or len(faces) != 1:
            raise Denied()
        frames.append(frame)
        rows.append(faces[0])
    best = verify_motion(frames, rows)
    features = [tuple(map(float, embed(frame, row))) for frame,row in zip(frames,rows)]
    cutoff = max(.55, float(threshold))
    secondary = max(.45, cutoff - .10)
    if any(cosine(a, b) < secondary for i, a in enumerate(features) for b in features[:i]):
        raise Denied()
    # lookup returns (existing response metadata, iterable of flat reference vectors)
    # or None for legacy only. Never fall back on a failed local match.
    record = lookup(code)
    if record is None:
        result = legacy(code, images[best])
    else:
        meta, vectors = record
        refs = [tuple(map(float, v)) for v in vectors]
        scores = [max((cosine(f,r) for r in refs), default=-1) for f in features]
        if scores[best] < cutoff or min(scores) < secondary:
            raise Denied(422, "Khuôn mặt không khớp tài khoản đang đăng nhập.")
        result = dict(meta, score=scores[best])
    if not result or result.get("ok") is False or str(result.get("code")) != code:
        raise Denied(422, "Khuôn mặt không khớp tài khoản đang đăng nhập.")
    return dict(result, live=True, ok=True)
