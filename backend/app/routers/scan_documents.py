# -*- coding: utf-8 -*-
"""Module Scan tài liệu lưu PDF — /api/scan-documents.
User chụp/chọn nhiều trang, frontend xoay/tăng nét rồi gửi ảnh JPEG;
backend ghép PDF A4, lưu storage/scan-documents/<user_code>/, mỗi user
chỉ thấy/xoá PDF của chính mình. Quyền module: scan-documents (mặc định
mọi role Xem+Sửa, admin thu hồi được trong Phân quyền)."""
import io
import os
import re
import shutil
import uuid
from datetime import timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
import numpy as np
from PIL import Image, ImageOps
from PyPDF2 import PdfWriter
from PyPDF2.generic import DictionaryObject, NameObject, NumberObject, DecodedStreamObject

from ..core.auth import verify_session
from ..core.db import execute, fetchall, fetchone, fetchone_commit
from .auth import _get_effective_permissions
from ..services import pdf_pages


# --- Tự cắt mép giấy (không cần OpenCV): giấy trắng/sáng ít bão hoà màu ->
# thành phần sáng lớn nhất -> lấp lỗ -> bao lồi -> tứ giác 4 góc -> nắn
# phối cảnh. Không nhận diện chắc chắn thì giữ nguyên ảnh (không cắt oan).

def _box_blur(a, r=2):
    # separable box blur with edge padding
    for axis in (0, 1):
        pad = [(r, r) if i == axis else (0, 0) for i in range(2)]
        p = np.pad(a, pad, mode='edge')
        c = np.cumsum(p, axis=axis, dtype=np.float64)
        c = np.pad(c, [(1, 0) if i == axis else (0, 0) for i in range(2)], mode='constant')
        hi = [slice(None)] * 2; lo = [slice(None)] * 2
        hi[axis] = slice(2 * r + 1, None); lo[axis] = slice(None, -(2 * r + 1))
        a = ((c[tuple(hi)] - c[tuple(lo)]) / (2 * r + 1)).astype(np.float32)
    return a

def _otsu(gray):
    hist = np.bincount(gray.ravel().astype(np.uint8), minlength=256).astype(np.float64)
    total = gray.size
    w0 = np.cumsum(hist); w1 = total - w0
    m = np.cumsum(hist * np.arange(256))
    with np.errstate(divide='ignore', invalid='ignore'):
        mu0 = m / np.maximum(w0, 1); mu1 = (m[-1] - m) / np.maximum(w1, 1)
        between = w0 * w1 * (mu0 - mu1) ** 2
    between[(w0 == 0) | (w1 == 0)] = 0
    return int(np.argmax(between))

def _largest_component(mask):
    # BFS labeling on downscaled mask (<=600px) using iterative flood fill via stack on runs
    h, w = mask.shape
    labels = np.zeros((h, w), dtype=np.int32)
    best, best_size, cur = 0, 0, 0
    ys, xs = np.nonzero(mask)
    pts = set(zip(ys.tolist(), xs.tolist()))
    from collections import deque
    while pts:
        cur += 1
        seed = pts.pop()
        q = deque([seed]); labels[seed] = cur; size = 0
        while q:
            y, x = q.popleft(); size += 1
            for ny, nx in ((y-1,x),(y+1,x),(y,x-1),(y,x+1)):
                if (ny, nx) in pts:
                    pts.discard((ny, nx)); labels[ny, nx] = cur; q.append((ny, nx))
        if size > best_size:
            best, best_size = cur, size
    return labels == best, best_size

def _fill_holes(mask):
    inv = ~mask
    comp, _ = _largest_component_border(inv)
    return ~comp

def _largest_component_border(mask):
    # component of mask touching border (background)
    h, w = mask.shape
    from collections import deque
    seen = np.zeros_like(mask)
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            if mask[y, x] and not seen[y, x]:
                seen[y, x] = True; q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if mask[y, x] and not seen[y, x]:
                seen[y, x] = True; q.append((y, x))
    while q:
        y, x = q.popleft()
        for ny, nx in ((y-1,x),(y+1,x),(y,x-1),(y,x+1)):
            if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                seen[ny, nx] = True; q.append((ny, nx))
    return seen, int(seen.sum())

def _convex_hull(points):
    pts = sorted(set(points))
    if len(pts) <= 2:
        return pts
    def cross(o, a, b):
        return (a[0]-o[0])*(b[1]-o[1]) - (a[1]-o[1])*(b[0]-o[0])
    lower = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]

def _pick_paper_quad(boundary, filled):
    """Chọn tứ giác giấy theo điểm F0.5 độ phủ vùng giấy thật, không phải
    diện tích lớn nhất: vật sáng dính giấy (khăn, mép bàn) kéo góc bao lồi
    ra xa, tứ giác max-area chứa cả bàn phím/mặt bàn. Góc khung giấy gần
    vuông (58-122 độ) chặn khung chéo. Cùng cơ chế scanDetect.js phía app.
    boundary: list[(x,y)] điểm biên vùng giấy đã lấp lỗ; filled: mask bool.
    Trả (quad 4 điểm, area) hoặc None."""
    import itertools
    import math
    h, w = filled.shape
    count = int(filled.sum())
    hull = _convex_hull(boundary)
    cand, seen = [], set()
    def add(pt):
        if pt not in seen:
            seen.add(pt); cand.append(pt)
    step = max(1, len(hull) // 16)
    for pt in hull[::step]:
        add(pt)
    extremes = [min(boundary, key=lambda p: p[0] + p[1]),
                max(boundary, key=lambda p: p[0] + p[1]),
                min(boundary, key=lambda p: p[1] - p[0]),
                max(boundary, key=lambda p: p[1] - p[0])]
    for pt in extremes:
        add(pt)
    bstep = max(1, len(boundary) // 24)
    for pt in boundary[::bstep]:
        if len(cand) >= 28:
            break
        add(pt)
    if len(cand) < 4:
        return None
    min_side = 0.08 * max(w, h)
    combos = []
    for raw in itertools.combinations(cand, 4):
        cx = sum(p[0] for p in raw) / 4
        cy = sum(p[1] for p in raw) / 4
        q = sorted(raw, key=lambda p: math.atan2(p[1] - cy, p[0] - cx))
        area2, sides, sign, ok = 0.0, [], 0, True
        for e in range(4):
            a, b, c = q[e], q[(e + 1) % 4], q[(e + 2) % 4]
            area2 += a[0] * b[1] - b[0] * a[1]
            sides.append(math.hypot(b[0] - a[0], b[1] - a[1]))
            cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
            if cross == 0 or (sign and (cross > 0) != (sign > 0)):
                ok = False; break
            sign = cross
        if not ok:
            continue
        area = abs(area2) / 2
        if area < 0.45 * count or area > 1.35 * count or area > 0.985 * w * h:
            continue
        if min(sides) < min_side:
            continue
        opp = max(sides[0] / sides[2], sides[2] / sides[0],
                  sides[1] / sides[3], sides[3] / sides[1])
        if opp > 2.5 or min(sides) / max(sides) < 0.32:
            continue
        for e in range(4):
            a, b, c = q[(e + 3) % 4], q[e], q[(e + 1) % 4]
            v1 = (a[0] - b[0], a[1] - b[1]); v2 = (c[0] - b[0], c[1] - b[1])
            cos = (v1[0] * v2[0] + v1[1] * v2[1]) / \
                ((math.hypot(*v1) or 1) * (math.hypot(*v2) or 1))
            deg = math.degrees(math.acos(max(-1.0, min(1.0, cos))))
            if deg < 58 or deg > 122:
                ok = False; break
        if ok:
            combos.append((abs(area - count) / count, q, area))
    if not combos:
        return None
    combos.sort(key=lambda t: t[0])
    gstep = max(3, round(min(w, h) / 40))
    gy, gx = np.mgrid[gstep // 2:h:gstep, gstep // 2:w:gstep]
    gx = gx.ravel().astype(np.float64); gy = gy.ravel().astype(np.float64)
    gf = filled[gy.astype(int), gx.astype(int)]
    best = None
    for _, q, area in combos[:250]:
        inside = np.ones(len(gx), dtype=bool)
        sgn = np.zeros(len(gx))
        for e in range(4):
            a, b = q[e], q[(e + 1) % 4]
            cross = (b[0] - a[0]) * (gy - a[1]) - (b[1] - a[1]) * (gx - a[0])
            nz = cross != 0
            inside &= ~nz | (sgn == 0) | ((cross > 0) == (sgn > 0))
            sgn = np.where(nz & (sgn == 0), cross, sgn)
        tp = int((inside & gf).sum()); fp = int((inside & ~gf).sum())
        fn = int((~inside & gf).sum())
        if not tp:
            continue
        precision = tp / (tp + fp); recall = tp / (tp + fn)
        if precision < 0.78 or recall < 0.5:
            continue
        f05 = 1.25 * precision * recall / (0.25 * precision + recall)
        if best is None or f05 > best[0]:
            best = (f05, q, area)
    return (best[1], best[2]) if best else None

def _refine_quad(q, boundary, w, h):
    """Khớp đường thẳng vào điểm biên thật dọc mỗi cạnh, góc = giao tuyến
    hai cạnh kề (kéo góc hụt về đúng mép giấy). Lệch quá xa giữ góc cũ."""
    import math
    pts = np.array(boundary, dtype=np.float64)
    tol = max(4.0, 0.015 * min(w, h))
    lines = []
    for e in range(4):
        a = np.array(q[e], dtype=np.float64)
        b = np.array(q[(e + 1) % 4], dtype=np.float64)
        d = b - a
        len2 = float(d @ d) or 1.0
        rel = pts - a
        t = (rel @ d) / len2
        dist = np.abs(rel[:, 0] * d[1] - rel[:, 1] * d[0]) / math.sqrt(len2)
        sel = pts[(t >= 0.1) & (t <= 0.9) & (dist <= tol)]
        if len(sel) < 8:
            lines.append((a, d)); continue
        m = sel.mean(axis=0)
        cov = np.cov((sel - m).T)
        theta = 0.5 * math.atan2(2 * cov[0, 1], cov[0, 0] - cov[1, 1])
        lines.append((m, np.array([math.cos(theta), math.sin(theta)])))
    max_move = 0.07 * max(w, h)
    out = []
    for e in range(4):
        corner = np.array(q[e], dtype=np.float64)
        p1, d1 = lines[(e + 3) % 4]
        p2, d2 = lines[e]
        det = d1[0] * d2[1] - d1[1] * d2[0]
        if abs(det) < 0.2:
            out.append(corner); continue
        r = p2 - p1
        t = (r[0] * d2[1] - r[1] * d2[0]) / det
        pt = p1 + d1 * t
        if np.linalg.norm(pt - corner) > max_move or \
                pt[0] < -0.02 * w or pt[0] > 1.02 * w or \
                pt[1] < -0.02 * h or pt[1] > 1.02 * h:
            out.append(corner)
        else:
            out.append(pt)
    return np.array(out)

def _order_quad(quad):
    q = np.array(quad, dtype=np.float64)  # x,y
    s = q.sum(axis=1); d = np.diff(q, axis=1).ravel()
    return np.array([q[np.argmin(s)], q[np.argmin(d)], q[np.argmax(s)], q[np.argmax(d)]])

def _detect_paper_quad(img):
    """Return ordered quad (4x2, full-res coords) or None."""
    W, H = img.size
    scale = min(1.0, 720 / max(W, H))
    small = img.resize((max(8, round(W * scale)), max(8, round(H * scale))), Image.BILINEAR)
    arr = np.asarray(small).astype(np.float32)
    gray = arr @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    gray = _box_blur(gray, 2)
    thr = _otsu(np.clip(gray, 0, 255))
    # paper: bright AND low saturation (white/grey) — excludes bright wood table
    mx = arr.max(axis=2); mn = arr.min(axis=2)
    sat = (mx - mn) / np.maximum(mx, 1)
    for sat_max in (0.26, 0.34, 0.45):
        q = _detect_with_mask(gray, (gray > max(thr, 110)) & (sat < sat_max), scale, W, H)
        if q is not None:
            return q
    return None

def _detect_with_mask(gray, bright, scale, W, H):
    # Giấy ở xa chỉ chiếm vài % khung hình vẫn phải cắt/warp được:
    # ngưỡng diện tích thấp, bù bằng kiểm tương phản + tỉ lệ cạnh dưới.
    frac = bright.mean()
    if frac < 0.03 or frac > 0.97:
        return None
    comp, size = _largest_component(bright)
    if size < 0.03 * bright.size:
        return None
    filled = _fill_holes(comp)
    # contrast check: inside vs outside mean
    if filled.all() or (~filled).sum() < 0.02 * filled.size:
        return None
    if gray[filled].mean() - gray[~filled].mean() < 22:
        return None
    # boundary points only, so hull corners are exact
    eroded = filled.copy()
    eroded[1:, :] &= filled[:-1, :]; eroded[:-1, :] &= filled[1:, :]
    eroded[:, 1:] &= filled[:, :-1]; eroded[:, :-1] &= filled[:, 1:]
    ys, xs = np.nonzero(filled & ~eroded)
    boundary = list(zip(xs.tolist(), ys.tolist()))
    res = _pick_paper_quad(boundary, filled)
    if not res:
        return None
    quad, area = res
    sh, sw = filled.shape
    q = _refine_quad(_order_quad(quad), boundary, sw, sh)
    # Bám cạnh: điểm ngay phía trong mỗi cạnh phải thuộc vùng giấy —
    # cạnh chéo kéo qua bàn phím/mặt bàn rớt kiểm này, không cắt oan.
    cx, cy = q.mean(axis=0)
    inset = max(3.0, 0.02 * min(sw, sh))
    for e in range(4):
        a, b = q[e], q[(e + 1) % 4]
        d = b - a
        length = np.linalg.norm(d) or 1.0
        n = np.array([-d[1], d[0]]) / length
        if (np.array([cx, cy]) - a) @ n < 0:
            n = -n
        hit = total = 0
        for t in np.arange(0.08, 0.921, 0.04):
            x = int(round(a[0] + d[0] * t + n[0] * inset))
            y = int(round(a[1] + d[1] * t + n[1] * inset))
            if 0 <= x < sw and 0 <= y < sh:
                total += 1
                hit += bool(filled[y, x])
        if total and hit / total < 0.45:
            return None
    return q / scale

def _warp_paper(img, quad):
    q = quad
    w_out = int(max(np.linalg.norm(q[1]-q[0]), np.linalg.norm(q[2]-q[3])))
    h_out = int(max(np.linalg.norm(q[3]-q[0]), np.linalg.norm(q[2]-q[1])))
    cap = 1800 / max(w_out, h_out, 1)
    if cap < 1:
        w_out, h_out = int(w_out * cap), int(h_out * cap)
    w_out = max(50, w_out); h_out = max(50, h_out)
    dst = np.array([[0, 0], [w_out-1, 0], [w_out-1, h_out-1], [0, h_out-1]], dtype=np.float64)
    # homography dst -> src
    A = []
    for (x, y), (u, v) in zip(dst, q):
        A.append([-x, -y, -1, 0, 0, 0, x*u, y*u, u])
        A.append([0, 0, 0, -x, -y, -1, x*v, y*v, v])
    _, _, vt = np.linalg.svd(np.array(A))
    Hm = vt[-1].reshape(3, 3)
    # Pillow samples pixel centers at (0.5, 0.5). Convert both coordinate
    # systems and let Pillow resample without full-frame NumPy grids.
    shift = np.array([[1, 0, .5], [0, 1, .5], [0, 0, 1]])
    matrix = shift @ Hm @ np.linalg.inv(shift)
    if abs(matrix[2, 2]) < 1e-12:
        raise ValueError("Invalid perspective")
    coeffs = (matrix / matrix[2, 2]).ravel()[:8].tolist()
    return img.transform((w_out, h_out), Image.Transform.PERSPECTIVE,
                         coeffs, Image.Resampling.BILINEAR, fillcolor="white")


def _autocrop_paper(img):
    q = _detect_paper_quad(img)
    if q is None:
        return img, False
    return _warp_paper(img, q), True


def _parse_corners(raw, img):
    """Góc tay từ client: JSON [[x,y]x4] chuẩn hoá 0..1 thứ tự
    trên-trái/trên-phải/dưới-phải/dưới-trái. Hợp lệ (lồi, đủ lớn) thì
    trả quad pixel để warp đúng góc user kéo; sai thì None (tự cắt)."""
    import json
    import math
    if not raw:
        return None
    try:
        pts = json.loads(raw)
        if len(pts) != 4:
            return None
        q = np.array([[float(x), float(y)] for x, y in pts], dtype=np.float64)
    except Exception:
        return None
    if not np.all(np.isfinite(q)) or q.min() < -0.05 or q.max() > 1.05:
        return None
    q = np.clip(q, 0.0, 1.0)
    signs = []
    for e in range(4):
        a, b, c = q[e], q[(e + 1) % 4], q[(e + 2) % 4]
        cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
        if cross == 0:
            return None
        signs.append(cross > 0)
    if len(set(signs)) != 1:
        return None
    area = abs(np.sum(q[:, 0] * np.roll(q[:, 1], -1)
                      - np.roll(q[:, 0], -1) * q[:, 1])) / 2
    if area < 0.02:
        return None
    return q * np.array([img.width - 1, img.height - 1], dtype=np.float64)


router = APIRouter(prefix="/api/scan-documents", tags=["scan-documents"])
BASE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "storage", "scan-documents")
SCAN_PAGES_BASE = os.path.join(BASE_DIR, "pages")  # cache trang anh WebP de xem trong app
MAX_PAGES = 30
MAX_PAGE_BYTES = 15 * 1024 * 1024
_ready = False


def _ensure_table():
    global _ready
    if _ready:
        return
    execute("""
        CREATE TABLE IF NOT EXISTS scan_documents (
            id SERIAL PRIMARY KEY,
            user_code VARCHAR(32) NOT NULL,
            title VARCHAR(200) NOT NULL,
            file_name VARCHAR(200) NOT NULL,
            page_count INTEGER NOT NULL DEFAULT 1,
            size_bytes BIGINT NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )""")
    execute("CREATE INDEX IF NOT EXISTS idx_scan_documents_user ON scan_documents(user_code, created_at DESC)")
    _ready = True


def _require_user(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
) -> dict:
    user = verify_session(x_user_code, x_user_role, x_user_dept, x_user_token)
    if user.get("user_role") != "admin":
        perm = _get_effective_permissions(user["user_code"]).get("scan-documents")
        # Chưa có dòng quyền = mặc định được dùng; bị thu hồi tường minh mới chặn.
        if perm is not None and not perm.get("can_view"):
            raise HTTPException(status_code=403, detail="Bạn chưa được cấp quyền Scan tài liệu")
    return user


def _require_user_file(
    x_user_code: Optional[str] = Header(None, alias="X-User-Code"),
    x_user_role: Optional[str] = Header(None, alias="X-User-Role"),
    x_user_dept: Optional[str] = Header(None, alias="X-User-Dept"),
    x_user_token: Optional[str] = Header(None, alias="X-User-Token"),
    user_code: Optional[str] = Query(None),
    user_role: Optional[str] = Query(None),
    token: Optional[str] = Query(None),
) -> dict:
    # Link PDF mo bang trinh duyet he thong (APK WebView khong mo duoc
    # blob PDF) khong gui duoc header phien -> nhan auth qua query,
    # cung co che link tai chia se tai lieu hien tai.
    user = verify_session(x_user_code or user_code, x_user_role or user_role,
                          x_user_dept, x_user_token or token)
    if user.get("user_role") != "admin":
        perm = _get_effective_permissions(user["user_code"]).get("scan-documents")
        if perm is not None and not perm.get("can_view"):
            raise HTTPException(status_code=403, detail="Bạn chưa được cấp quyền Scan tài liệu")
    return user


def _safe_title(raw: str) -> str:
    title = re.sub(r"\s+", " ", (raw or "").strip())[:160]
    return title or "Tài liệu scan"


def _pdf_name(title: str) -> str:
    name = re.sub(r"[\\/:*?\"<>|]+", "-", title).strip(" .-") or "tai-lieu-scan"
    return f"{name}.pdf"


def _row_out(row: dict) -> dict:
    created = row.get("created_at")
    if hasattr(created, "isoformat"):
        created_iso = (created if created.tzinfo
                       else created.replace(tzinfo=timezone.utc)).isoformat()
    else:
        created_iso = str(created or "")
    return {
        "id": row["id"], "title": row["title"], "file_name": row["file_name"],
        "page_count": row["page_count"], "size_bytes": int(row["size_bytes"] or 0),
        "created_at": created_iso,
    }


@router.get("")
def list_scans(user: dict = Depends(_require_user)):
    _ensure_table()
    rows = fetchall(
        "SELECT * FROM scan_documents WHERE user_code = :code ORDER BY created_at DESC, id DESC LIMIT 200",
        {"code": user["user_code"]})
    return {"data": [_row_out(r) for r in rows]}


def _add_scan_jpeg(writer, jpeg, width, height):
    """Embed an RGB JPEG as an image XObject, scaling on paper, not in RAM."""
    pw, ph = (210, 297) if width <= height else (297, 210)
    pw, ph = pw * 72 / 25.4, ph * 72 / 25.4
    # Keep A4 exact despite camera pixel rounding. For other aspect ratios
    # fit the paper to the image so no pixels are cropped or padded.
    if abs(min(width, height) - max(width, height) * 210 / 297) > 1:
        scale = min(pw / width, ph / height)
        pw, ph = width * scale, height * scale
    writer.add_blank_page(width=pw, height=ph)
    page = writer.pages[-1]
    image = DecodedStreamObject()
    image.set_data(jpeg)
    image.update({
        NameObject("/Type"): NameObject("/XObject"),
        NameObject("/Subtype"): NameObject("/Image"),
        NameObject("/Filter"): NameObject("/DCTDecode"),
        NameObject("/ColorSpace"): NameObject("/DeviceRGB"),
        NameObject("/BitsPerComponent"): NumberObject(8),
        NameObject("/Width"): NumberObject(width),
        NameObject("/Height"): NumberObject(height),
    })
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/XObject"): DictionaryObject({NameObject("/Scan"): writer._add_object(image)})
    })
    placement = DecodedStreamObject()
    placement.set_data(
        f"q {pw:.5f} 0 0 {ph:.5f} 0 0 cm /Scan Do Q".encode("ascii")
    )
    page[NameObject("/Contents")] = writer._add_object(placement)


@router.post("")
def create_scan(title: str = Form(""), files: List[UploadFile] = File(...),
                autocrop: List[str] = Form([]),
                corners: List[str] = Form([]),
                user: dict = Depends(_require_user)):
    _ensure_table()
    if not files or len(files) > MAX_PAGES:
        raise HTTPException(status_code=400, detail=f"Cần 1–{MAX_PAGES} trang scan")
    writer = PdfWriter()
    cropped = 0
    for idx, f in enumerate(files):
        data = f.file.read(MAX_PAGE_BYTES + 1)
        if not data or len(data) > MAX_PAGE_BYTES:
            raise HTTPException(status_code=400, detail="Ảnh trang quá lớn (tối đa 15MB/trang)")
        try:
            img = Image.open(io.BytesIO(data))
            # Only pass through plain camera JPEGs. Keep EXIF, metadata and
            # non-RGB files on the normal decode/normalize path.
            direct = (img.format == "JPEG" and img.mode == "RGB"
                      and max(img.size) <= 2200 and len(data) <= 2 * 1024 * 1024
                      and all((tag == "APP0" and block.startswith(b"JFIF\0"))
                              or (tag == "APP2" and block.startswith(b"ICC_PROFILE\0"))
                              for tag, block in img.applist)
                      and data.endswith(b"\xff\xd9")
                      and idx < len(autocrop) and autocrop[idx] == "0"
                      and not (idx < len(corners) and corners[idx]))
            if direct:
                img.load()  # reject corrupt images before storing
            else:
                img = ImageOps.exif_transpose(img).convert("RGB")
        except Exception:
            raise HTTPException(status_code=400, detail="Có trang không phải ảnh hợp lệ")
        if direct:
            _add_scan_jpeg(writer, data, *img.size)
            continue
        # Góc tay user kéo sau chụp: warp đúng 4 góc đó. Không có góc tay
        # thì tự cắt mép + nắn thẳng (mặc định bật, tắt từng trang được).
        manual_q = _parse_corners(corners[idx], img) if idx < len(corners) else None
        if idx < len(corners) and corners[idx] and manual_q is None:
            raise HTTPException(422, f"Khung trang {idx + 1} không hợp lệ. Hãy chỉnh lại 4 góc.")
        if manual_q is not None:
            try:
                img = _warp_paper(img, manual_q)
                cropped += 1
            except (ValueError, np.linalg.LinAlgError, OSError) as exc:
                raise HTTPException(422, f"Không nắn được trang {idx + 1}. Hãy chỉnh lại 4 góc.") from exc
        else:
            want_crop = autocrop[idx] != "0" if idx < len(autocrop) else True
            if want_crop:
                try:
                    img, did = _autocrop_paper(img)
                    cropped += 1 if did else 0
                except Exception:
                    pass  # lỗi nhận diện -> giữ nguyên trang, không hỏng cả file
        img.thumbnail((1754, 1754), Image.Resampling.LANCZOS)
        encoded = io.BytesIO()
        img.save(encoded, "JPEG", quality=88)
        _add_scan_jpeg(writer, encoded.getvalue(), *img.size)
    title = _safe_title(title)
    user_dir = os.path.join(BASE_DIR, re.sub(r"[^A-Za-z0-9_-]", "_", user["user_code"]))
    os.makedirs(user_dir, exist_ok=True)
    stored = f"{uuid.uuid4().hex}.pdf"
    path = os.path.join(user_dir, stored)
    with open(path, "xb") as pdf:
        writer.write(pdf)
        size = pdf.tell()
    row = fetchone_commit(
        """INSERT INTO scan_documents (user_code, title, file_name, page_count, size_bytes)
           VALUES (:code, :title, :file_name, :pages, :size)
           RETURNING id, title, file_name, page_count, size_bytes, created_at""",
        {"code": user["user_code"], "title": title, "file_name": stored,
         "pages": len(files), "size": size})
    msg = f"Đã lưu PDF {len(files)} trang"
    if cropped:
        msg += f" · cắt/nắn mép giấy {cropped}/{len(files)} trang"
    return {"data": _row_out(row), "message": msg, "cropped_pages": cropped}


def _own_row(scan_id: int, user: dict) -> dict:
    _ensure_table()
    row = fetchone("SELECT * FROM scan_documents WHERE id = :id AND user_code = :code",
                   {"id": scan_id, "code": user["user_code"]})
    if not row:
        raise HTTPException(status_code=404, detail="Không thấy tài liệu scan")
    return row


@router.get("/{scan_id}/file")
def download_scan(scan_id: int, download: int = 0, user: dict = Depends(_require_user_file)):
    row = _own_row(scan_id, user)
    path = os.path.join(BASE_DIR, re.sub(r"[^A-Za-z0-9_-]", "_", user["user_code"]), row["file_name"])
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="File PDF không còn trên server")
    return FileResponse(path, media_type="application/pdf", filename=_pdf_name(row["title"]),
                        content_disposition_type="attachment" if download else "inline")


_SCAN_DOC_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_SCAN_PAGE_FILE_RE = re.compile(r"^p-\d{3}\.webp$")


@router.get("/{scan_id}/pages")
def scan_pdf_pages(scan_id: int, user: dict = Depends(_require_user)):
    """Trang anh WebP de xem PDF ngay trong app (WebView khong render PDF)."""
    row = _own_row(scan_id, user)
    doc_id = os.path.splitext(row["file_name"])[0]
    manifest = pdf_pages.read_manifest(doc_id, SCAN_PAGES_BASE)
    if not manifest:
        path = os.path.join(BASE_DIR, re.sub(r"[^A-Za-z0-9_-]", "_", user["user_code"]), row["file_name"])
        if not os.path.isfile(path):
            raise HTTPException(status_code=404, detail="File PDF không còn trên server")
        try:
            manifest = pdf_pages.convert_pdf_to_webp(path, doc_id, SCAN_PAGES_BASE)
        except Exception:
            raise HTTPException(status_code=400,
                                detail="PDF này chưa xem trước được, hãy bấm tải về máy")
    base = f"/api/scan-documents/pages/{doc_id}"
    return {"data": {"ready": True, "converting": False,
                     "page_count": manifest.get("page_count", len(manifest.get("pages", []))),
                     "pages": [f"{base}/{p}" for p in manifest.get("pages", [])]}}


@router.get("/pages/{doc_id}/{page_file}")
def scan_pdf_page_image(doc_id: str, page_file: str):
    # doc_id la uuid hex khong doan duoc, mau file chat che (nhu trang anh Thong bao).
    if not _SCAN_DOC_ID_RE.match(doc_id) or not _SCAN_PAGE_FILE_RE.match(page_file):
        raise HTTPException(status_code=400, detail="Yêu cầu không hợp lệ")
    file_path = os.path.join(SCAN_PAGES_BASE, doc_id, page_file)
    real_path = os.path.realpath(file_path)
    if not real_path.startswith(os.path.realpath(SCAN_PAGES_BASE)):
        raise HTTPException(status_code=400, detail="Đường dẫn file không hợp lệ")
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="Trang ảnh chưa sẵn sàng")
    return FileResponse(file_path, media_type="image/webp",
                        headers={"Cache-Control": "public, max-age=31536000, immutable"})


@router.delete("/{scan_id}")
def delete_scan(scan_id: int, user: dict = Depends(_require_user)):
    row = _own_row(scan_id, user)
    path = os.path.join(BASE_DIR, re.sub(r"[^A-Za-z0-9_-]", "_", user["user_code"]), row["file_name"])
    execute("DELETE FROM scan_documents WHERE id = :id", {"id": scan_id})
    try:
        os.remove(path)
    except OSError:
        pass
    shutil.rmtree(os.path.join(SCAN_PAGES_BASE, os.path.splitext(row["file_name"])[0]),
                  ignore_errors=True)
    return {"message": "Đã xoá tài liệu scan"}
