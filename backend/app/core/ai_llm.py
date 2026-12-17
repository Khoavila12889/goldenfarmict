# -*- coding: utf-8 -*-
"""
Lõi LLM cho Trợ lý AI nội bộ GoldenFarmICT (2026-12-15, lệnh anh Khoa).

Nâng cấp từ truy hồi thuần (bot_demo) lên LLM diễn đạt tự nhiên, nhưng
vẫn bám dữ liệu thật đã truy hồi (ITG / website / NCUD / tài liệu):
- Admin gán API token/key + chọn model trong Cài đặt hệ thống
  (Cài đặt -> Trợ lý AI (LLM) là nơi quản trị duy nhất).
  Ba nhà cung cấp: GoldenFarm Gateway (9Router, mặc định của hệ
  thống), Google Gemini và ChatGPT (OpenAI). Đổi provider/model/
  base URL/key ngay trong Settings, không sửa code/file thủ công.
- Đây là API key/token của nhà cung cấp (Google AI Studio / OpenAI
  Platform), không phải đăng nhập tài khoản thuê bao Google AI Pro /
  ChatGPT Plus — hai gói thuê bao đó không cấp quyền gọi API.
- Key chỉ lưu phía server ở storage/ai-llm/config.json (chmod 600),
  API đọc cấu hình chỉ trả dạng che (••••1234), không bao giờ trả key
  đầy đủ về trình duyệt, không ghi key vào log.
- LLM chỉ được diễn đạt lại dữ liệu truy hồi kèm theo (grounded):
  không tự bịa số bán/giá/công thức; thiếu dữ liệu thì nói rõ chưa có.
- LLM tắt / chưa có key / lỗi / quá hạn mức giờ -> bot tự trả bản
  truy hồi cũ, không hỏng tính năng.
- Giới hạn phạm vi công ty (mặc định BẬT, admin chỉnh trong Settings):
  câu hỏi cá nhân/ngoài Golden Farm bị chặn xác định ngay tại server
  trước truy hồi và trước LLM, nên không tốn token và không chạm dữ
  liệu nhạy cảm. Câu mơ hồ được hỏi làm rõ thay vì chặn cứng.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

import requests

logger = logging.getLogger("ai_llm")
logger.setLevel(logging.INFO)
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter(
        "%(asctime)s %(levelname)s %(name)s %(message)s"))
    logger.addHandler(_handler)
    logger.propagate = False

BASE = Path(os.environ.get(
    "AI_LLM_DIR",
    str(Path(__file__).resolve().parents[2] / "storage" / "ai-llm"),
))
CONFIG_PATH = BASE / "config.json"

PROVIDERS = {
    "goldenfarm": {
        "label": "GoldenFarm Gateway (9Router)",
        "kind": "openai",
        "default_model": "ag/gemini-3-flash",
        "models": ["ag/gemini-3-flash"],
        "env_key": "GOLDENFARM_API_KEY",
        "default_base_url": "https://api.goldenfarm.com.vn/v1",
    },
    "google": {
        "label": "Google Gemini",
        "kind": "google",
        "default_model": "gemini-2.5-flash",
        "models": ["gemini-2.5-flash", "gemini-2.5-flash-lite",
                   "gemini-2.5-pro"],
        "env_key": "GEMINI_API_KEY",
        "default_base_url": "https://generativelanguage.googleapis.com/v1beta",
    },
    "openai": {
        "label": "ChatGPT (OpenAI)",
        "kind": "openai",
        "default_model": "gpt-4o-mini",
        "models": ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"],
        "env_key": "OPENAI_API_KEY",
        "default_base_url": "https://api.openai.com/v1",
    },
}

DEFAULT_SCOPE_REFUSAL = (
    "Em chỉ hỗ trợ các nội dung liên quan đến sản phẩm, công thức, "
    "tài liệu và công việc tại Golden Farm. Anh/chị hỏi giúp em về "
    "sản phẩm, giá bán, công thức NCUD, đơn hàng, tài liệu hoặc quy "
    "trình nội bộ nhé."
)
SCOPE_CLARIFY = (
    "Anh/chị cho em biết câu hỏi này liên quan đến sản phẩm, tài liệu "
    "hay công việc nào tại Golden Farm để em tra đúng dữ liệu nhé."
)

DEFAULT_SUGGESTIONS = [
    {"id": "seed-halal", "label": "Chứng nhận Halal",
     "question": "Tìm chứng nhận Halal", "departments": ["Hồ sơ chất lượng"],
     "sort_order": 10, "enabled": True, "icon": "shield"},
    {"id": "seed-san-xuat", "label": "Quy trình sản xuất",
     "question": "Tìm quy trình sản xuất", "departments": ["Sản Xuất"],
     "sort_order": 10, "enabled": True, "icon": "factory"},
]
SUGGESTION_ICONS = {"sparkles", "shield", "factory", "users", "file",
                    "wallet", "todo", "calendar", "ticket", "clock",
                    "package", "book"}

DEFAULTS = {
    "enabled": False,
    "suggestions": DEFAULT_SUGGESTIONS,
    "company_scope_enabled": True,
    "company_scope_refusal": DEFAULT_SCOPE_REFUSAL,
    "provider": "goldenfarm",
    "temperature": 0.2,
    "timeout_seconds": 30,
    "hourly_limit": 60,
    "extra_instructions": "",
    "providers": {
        name: {"model": cfg["default_model"], "api_key": "", "base_url": ""}
        for name, cfg in PROVIDERS.items()
    },
    "last_test": None,
    "updated_at": None,
    "updated_by": None,
}

# Hạn mức mặc định gọi LLM mỗi user/giờ (admin chỉnh trong Settings)
# để tránh cháy quota khi ai đó hỏi dồn.
HOURLY_LIMIT = 60
_calls_lock = threading.Lock()
_calls = {}  # user_code -> [timestamps]


def _clean_suggestions(value, user_code=""):
    if value is None:
        value = DEFAULT_SUGGESTIONS
    if not isinstance(value, list) or len(value) > 100:
        raise ValueError("Danh sách gợi ý tối đa 100 mục")
    out, seen = [], set()
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    for idx, item in enumerate(value):
        if not isinstance(item, dict):
            raise ValueError("Gợi ý không hợp lệ")
        label = re.sub(r"\s+", " ", str(item.get("label") or "")).strip()
        question = re.sub(r"\s+", " ", str(item.get("question") or "")).strip()
        if not label or len(label) > 80:
            raise ValueError("Nhãn gợi ý phải từ 1 đến 80 ký tự")
        if not question or len(question) > 300:
            raise ValueError("Câu hỏi gợi ý phải từ 1 đến 300 ký tự")
        departments = item.get("departments") or []
        if not isinstance(departments, list) or len(departments) > 30:
            raise ValueError("Phòng ban áp dụng không hợp lệ")
        departments = list(dict.fromkeys(
            re.sub(r"\s+", " ", str(d)).strip()[:80]
            for d in departments if str(d).strip()))
        key = (_scope_norm(label), _scope_norm(question),
               tuple(sorted(_scope_norm(d) for d in departments)))
        if key in seen:
            raise ValueError(f"Gợi ý bị trùng: {label}")
        seen.add(key)
        try:
            sort_order = min(9999, max(-9999, int(item.get("sort_order", idx + 1))))
        except Exception:
            sort_order = idx + 1
        icon = str(item.get("icon") or "sparkles").strip().lower()
        if icon not in SUGGESTION_ICONS:
            icon = "sparkles"
        sid = re.sub(r"[^a-zA-Z0-9_-]", "", str(item.get("id") or ""))[:64]
        out.append({
            "id": sid or f"sug-{idx + 1}-{stamp}",
            "label": label, "question": question,
            "departments": departments, "sort_order": sort_order,
            "enabled": bool(item.get("enabled", True)), "icon": icon,
            "updated_by": user_code or str(item.get("updated_by") or ""),
            "updated_at": stamp if user_code else str(item.get("updated_at") or ""),
        })
    return sorted(out, key=lambda x: (x["sort_order"], _scope_norm(x["label"])))


def load_config() -> dict:
    cfg = json.loads(json.dumps(DEFAULTS))
    try:
        raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except Exception:
        raw = {}
    if isinstance(raw, dict):
        for key in ("enabled", "company_scope_enabled",
                    "company_scope_refusal", "provider", "temperature",
                    "timeout_seconds", "hourly_limit",
                    "extra_instructions", "suggestions", "last_test",
                    "updated_at", "updated_by"):
            if key in raw:
                cfg[key] = raw[key]
        for name in PROVIDERS:
            saved = (raw.get("providers") or {}).get(name) or {}
            for field in ("model", "api_key", "base_url"):
                if saved.get(field):
                    cfg["providers"][name][field] = saved[field]
    if cfg["provider"] not in PROVIDERS:
        cfg["provider"] = "goldenfarm"
    try:
        cfg["temperature"] = min(1.0, max(0.0, float(cfg["temperature"])))
    except Exception:
        cfg["temperature"] = 0.2
    try:
        cfg["timeout_seconds"] = min(60, max(5, int(cfg["timeout_seconds"])))
    except Exception:
        cfg["timeout_seconds"] = 30
    try:
        cfg["hourly_limit"] = min(600, max(1, int(cfg["hourly_limit"])))
    except Exception:
        cfg["hourly_limit"] = HOURLY_LIMIT
    cfg["company_scope_enabled"] = bool(cfg.get("company_scope_enabled", True))
    refusal = str(cfg.get("company_scope_refusal") or "").strip()[:500]
    cfg["company_scope_refusal"] = refusal or DEFAULT_SCOPE_REFUSAL
    try:
        cfg["suggestions"] = _clean_suggestions(cfg.get("suggestions"))
    except Exception:
        cfg["suggestions"] = json.loads(json.dumps(DEFAULT_SUGGESTIONS))
    return cfg


def save_config(cfg: dict) -> None:
    BASE.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(BASE, 0o700)
    except Exception:
        pass
    # Giữ bản cấu hình trước đó để khôi phục khi cần (cùng chmod 600).
    if CONFIG_PATH.is_file():
        try:
            backup = BASE / "config.json.bak"
            backup.write_bytes(CONFIG_PATH.read_bytes())
            os.chmod(backup, 0o600)
        except Exception:
            pass
    tmp = BASE / "config.json.tmp"
    tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2),
                   encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except Exception:
        pass
    tmp.replace(CONFIG_PATH)
    try:
        os.chmod(CONFIG_PATH, 0o600)
    except Exception:
        pass


def _effective_key(cfg: dict, provider: str) -> str:
    key = (cfg["providers"][provider].get("api_key") or "").strip()
    if key:
        return key
    return (os.environ.get(PROVIDERS[provider]["env_key"]) or "").strip()


def _mask(key: str) -> str:
    if not key:
        return ""
    return "••••" + key[-4:] if len(key) > 4 else "••••"


def public_config(cfg: dict) -> dict:
    """Cấu hình cho trang Cài đặt — key chỉ dạng che, không lộ đầy đủ."""
    providers = {}
    for name, meta in PROVIDERS.items():
        saved = cfg["providers"][name]
        key = _effective_key(cfg, name)
        providers[name] = {
            "label": meta["label"],
            "kind": meta["kind"],
            "default_model": meta["default_model"],
            "models": meta.get("models") or [meta["default_model"]],
            "model": saved.get("model") or meta["default_model"],
            "base_url": saved.get("base_url") or "",
            "default_base_url": meta["default_base_url"],
            "key_set": bool(key),
            "key_masked": _mask(key),
            "key_source": ("settings" if (saved.get("api_key") or "").strip()
                           else ("env" if key else "")),
        }
    return {
        "enabled": bool(cfg["enabled"]),
        "company_scope_enabled": bool(cfg.get("company_scope_enabled", True)),
        "company_scope_refusal": cfg.get("company_scope_refusal")
                                 or DEFAULT_SCOPE_REFUSAL,
        "provider": cfg["provider"],
        "temperature": cfg["temperature"],
        "timeout_seconds": cfg["timeout_seconds"],
        "hourly_limit": cfg["hourly_limit"],
        "extra_instructions": cfg.get("extra_instructions") or "",
        "suggestions": cfg.get("suggestions") or [],
        "providers": providers,
        "last_test": cfg.get("last_test"),
        "updated_at": cfg.get("updated_at"),
        "updated_by": cfg.get("updated_by"),
    }


def status(cfg: dict = None) -> dict:
    """Trạng thái cho trang Trợ lý AI — không chứa key."""
    cfg = cfg or load_config()
    provider = cfg["provider"]
    return {
        "enabled": bool(cfg["enabled"]),
        "company_scope_enabled": bool(cfg.get("company_scope_enabled", True)),
        "provider": provider,
        "provider_label": PROVIDERS[provider]["label"],
        "model": cfg["providers"][provider].get("model")
                 or PROVIDERS[provider]["default_model"],
        "configured": bool(_effective_key(cfg, provider)),
    }


def _validate_base_url(value: str) -> str:
    """Base URL phải là https (hoặc http localhost khi dev) và không
    chứa credential nhúng trong URL — tránh gửi key tới endpoint lạ."""
    url = str(value or "").strip().rstrip("/")[:300]
    if not url:
        return ""
    parsed = urlparse(url)
    local = parsed.hostname in ("localhost", "127.0.0.1")
    if parsed.scheme != "https" and not (local and parsed.scheme == "http"):
        raise ValueError("Base URL phải bắt đầu bằng https://")
    if not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("Base URL không hợp lệ")
    return url


def apply_update(cfg: dict, body: dict, user_code: str) -> dict:
    """Áp cấu hình admin gửi. api_key rỗng = giữ key cũ (không xóa
    ngoài ý muốn); muốn xóa thì gửi clear_key=true cho provider đó."""
    body = body or {}
    if "enabled" in body:
        cfg["enabled"] = bool(body["enabled"])
    if "company_scope_enabled" in body:
        cfg["company_scope_enabled"] = bool(body["company_scope_enabled"])
    if "company_scope_refusal" in body:
        refusal = str(body["company_scope_refusal"] or "").strip()[:500]
        cfg["company_scope_refusal"] = refusal or DEFAULT_SCOPE_REFUSAL
    if body.get("provider") in PROVIDERS:
        cfg["provider"] = body["provider"]
    if "temperature" in body:
        try:
            cfg["temperature"] = min(1.0, max(0.0, float(body["temperature"])))
        except Exception:
            pass
    if "timeout_seconds" in body:
        try:
            cfg["timeout_seconds"] = min(60, max(5, int(body["timeout_seconds"])))
        except Exception:
            pass
    if "hourly_limit" in body:
        try:
            cfg["hourly_limit"] = min(600, max(1, int(body["hourly_limit"])))
        except Exception:
            pass
    if "extra_instructions" in body:
        cfg["extra_instructions"] = str(body["extra_instructions"] or "")[:2000]
    if "suggestions" in body:
        cfg["suggestions"] = _clean_suggestions(body["suggestions"], user_code)
    for name in PROVIDERS:
        incoming = (body.get("providers") or {}).get(name) or {}
        saved = cfg["providers"][name]
        if incoming.get("model"):
            saved["model"] = str(incoming["model"]).strip()[:120]
        if "base_url" in incoming:
            saved["base_url"] = _validate_base_url(incoming["base_url"])
        if incoming.get("clear_key"):
            saved["api_key"] = ""
        elif (incoming.get("api_key") or "").strip():
            saved["api_key"] = str(incoming["api_key"]).strip()
    cfg["updated_at"] = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    cfg["updated_by"] = user_code
    save_config(cfg)
    return cfg


# ---------------------------------------------------- giới hạn phạm vi
# Bộ lọc xác định (không dùng LLM) chạy trước truy hồi. Mục tiêu là
# chặn rõ chủ đề cá nhân/ngoài công ty mà không chặn nhầm tên sản phẩm,
# món, file hoặc câu follow-up ngắn trong hội thoại công ty.

def _scope_norm(text: str) -> str:
    text = (text or "").replace("đ", "d").replace("Đ", "D")
    text = "".join(
        c for c in unicodedata.normalize("NFD", text)
        if unicodedata.category(c) != "Mn"
    ).lower()
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", text)).strip()


def _has_phrase(norm: str, phrases) -> bool:
    padded = f" {norm} "
    return any(f" {phrase} " in padded for phrase in phrases)


_COMPANY_ANCHORS = (
    # Công ty / thương hiệu / sản phẩm / công thức
    "golden farm", "goldenfarm", "canh dong vang", "mama rosa", "vi a",
    "hush", "ncud", "nghien cuu ung dung", "cong ty", "noi bo",
    "san pham", "thuong hieu", "siro", "sinh to", "mut trai cay",
    "bo dau phong", "nuoc cot", "trai cay", "nguyen lieu",
    "dinh luong", "cong thuc", "pha che", "thuc don", "menu",
    "gia ban", "bang gia", "quy cach", "dong goi", "han su dung",
    "bao quan", "thanh phan", "mojito", "matcha", "tra dao",
    "chanh day", "viet quat", "phuc bon tu", "tran chau", "topping",
    # Bán hàng / vận hành / tài liệu / module nội bộ
    "doanh thu", "doanh so", "ban chay", "ban hang", "don hang",
    "khach hang", "dai ly", "nha phan phoi", "sieu thi", "kenh ban",
    "ton kho", "xuat kho", "nhap kho", "kho hang", "giao hang",
    "van chuyen", "hoa don", "chung tu", "phieu xuat", "bao cao",
    "kpi", "chi tieu", "ke hoach cong viec", "cong viec", "todo",
    "du an", "quy trinh", "quy dinh", "chinh sach", "noi quy",
    "bieu mau", "tai lieu", "hop dong", "cham cong", "ca lam",
    "lich lam", "tang ca", "nghi phep", "phieu luong", "bang luong",
    "luong thang", "bao hiem xa hoi", "hop dong lao dong",
    "nhan vien", "phong ban", "truong phong", "booking", "dat phong",
    "phong hop", "lich hop", "ticket", "ho tro ky thuat", "thiet bi",
    "license", "phan quyen", "tai khoan cong ty", "email cong ty",
    "trung tam don hang", "quan ly cong thuc", "in cong thuc",
    "xem luong", "luong cua toi", "tao todo", "huong dan todo",
    "halal", "chung nhan", "chung chi", "iso", "haccp", "kiem nghiem",
    "mayonnaise", "kewpie", "mut", "gia canh tranh", "hang canh tranh",
    "coop", "lotte", "aeon", "mega", "tt bac", "tt nam",
    "xlsx", "docx", "pdf",
    "ho so", "di tre", "di muon", "ve som", "ky luat lao dong",
    "tai lieu cua toi", "ticket cua toi", "booking hom nay",
    "cham cong hom nay", "tao task", "giao viec",
)

_OFF_TOPIC = {
    "giai_tri": (
        "phim", "ca si", "bai hat", "nghe nhac", "bong da", "the thao",
        "game", "tro choi", "truyen tranh", "tieu thuyet", "lam tho",
        "ke chuyen cuoi", "tu vi", "chiem tinh", "cung hoang dao",
    ),
    "doi_song_ca_nhan": (
        "tinh yeu", "nguoi yeu", "hon nhan", "ly hon", "gia dinh toi",
        "suc khoe cua toi", "suc khoe ca nhan", "chua benh",
        "uong thuoc", "giam can",
        "an kieng", "du lich ca nhan", "ve may bay", "khach san cho toi",
        "mua nha", "mua xe", "vay tien ca nhan",
    ),
    "hoc_tap_ca_nhan": (
        "bai tap", "giai toan", "hoc tieng anh", "luyen thi",
        "luan van", "do an tot nghiep", "lam van", "viet van",
    ),
    "dau_tu_ca_nhan": (
        "dau tu", "chung khoan", "co phieu", "crypto", "bitcoin",
        "gia vang", "bat dong san", "forex", "vay von ca nhan",
    ),
    "kien_thuc_chung": (
        "thoi tiet", "tin tuc", "chinh tri", "lich su", "dia ly",
        "khoa hoc", "vu tru", "tong thong", "thu do", "dan so",
        "luat giao thong",
    ),
    "viet_ho_ca_nhan": (
        "lam cv", "viet cv", "don xin viec", "thu tinh",
        "caption facebook", "bai dang facebook ca nhan", "email ca nhan",
    ),
}

# Mục đích cá nhân rõ ràng vẫn chặn kể cả khi nhắc tên công ty
# (ví dụ viết CV xin việc, đầu tư cá nhân).
_PERSONAL_OVERRIDE = (
    "ca nhan", "cho rieng toi", "cv xin viec", "don xin viec",
    "dau tu ca nhan", "suc khoe ca nhan", "hoc ca nhan",
)

_AMBIGUOUS_REQUESTS = (
    "viet", "soan", "dich", "giai thich", "tu van", "phan tich",
    "tom tat", "sua loi", "lap trinh", "viet code", "ke hoach",
)

_FOLLOW_UP = (
    "con", "the con", "vay con", "cai do", "loai do", "mon do",
    "san pham do", "gia sao", "bao nhieu", "chi tiet hon",
    "tiep tuc", "roi sao", "o dau", "khi nao", "nhu the nao",
    "co khong", "duoc khong", "loai nao", "cai nao",
)


def _history_has_company_context(history) -> bool:
    """Chỉ xét câu hỏi gần nhất của user; lời chào đầu phiên không tính
    là ngữ cảnh để tránh cho qua follow-up mơ hồ ngay từ đầu."""
    turns = [t for t in (history or []) if isinstance(t, dict)]
    for turn in reversed(turns):
        if turn.get("who") != "me":
            continue
        norm = _scope_norm(str(turn.get("text") or ""))
        if not norm:
            continue
        if _has_phrase(norm, _PERSONAL_OVERRIDE):
            return False
        if any(_has_phrase(norm, phrases) for phrases in _OFF_TOPIC.values()):
            return False
        return _has_phrase(norm, _COMPANY_ANCHORS) or len(norm.split()) <= 6
    return False


def classify_company_scope(question: str, history=None,
                           cfg: dict = None) -> dict:
    """Phân loại phạm vi trước truy hồi/LLM.

    Trả action=allow|block|clarify. Block/clarify đều không được gọi
    truy hồi dữ liệu hay LLM ở tầng route.
    """
    cfg = cfg or load_config()
    if not cfg.get("company_scope_enabled", True):
        return {"allowed": True, "action": "allow", "category": "tat_gioi_han"}
    norm = _scope_norm(question)
    if not norm:
        return {"allowed": False, "action": "clarify", "category": "mo_ho"}

    has_company = _has_phrase(norm, _COMPANY_ANCHORS)
    off_category = next(
        (name for name, phrases in _OFF_TOPIC.items()
         if _has_phrase(norm, phrases)),
        None,
    )

    # Follow-up ngắn nối tiếp hội thoại công ty: cho qua, trừ khi câu
    # mới tự nó đã là chủ đề cá nhân rõ ràng.
    if (not off_category and _history_has_company_context(history)
            and (len(norm.split()) <= 8 or _has_phrase(norm, _FOLLOW_UP))):
        return {"allowed": True, "action": "allow", "category": "follow_up"}

    if _has_phrase(norm, _PERSONAL_OVERRIDE) and not _has_phrase(
            norm, ("phieu luong", "luong thang", "xem luong", "cham cong", "nghi phep", "tai lieu cua toi", "ticket cua toi")):
        return {"allowed": False, "action": "block",
                "category": off_category or "ca_nhan"}
    if off_category and not has_company:
        return {"allowed": False, "action": "block", "category": off_category}
    if has_company:
        return {"allowed": True, "action": "allow", "category": "cong_ty"}

    # Tên món/sản phẩm/file thường là cụm ngắn không có từ khóa chuẩn;
    # cho qua retrieval-first để không chặn nhầm.
    if len(norm.split()) <= 6 and not _has_phrase(norm, _AMBIGUOUS_REQUESTS):
        return {"allowed": True, "action": "allow", "category": "cum_ngan"}

    # Yêu cầu chung chung hoặc câu dài chưa gắn công ty: hỏi làm rõ,
    # không gọi LLM và không truy hồi dữ liệu nhạy cảm.
    return {"allowed": False, "action": "clarify", "category": "mo_ho"}


def log_scope_block(user_code: str, question: str, decision: dict) -> None:
    """Log thống kê chặn: user + thời gian của log backend + nhóm chủ
    đề. Không lưu nội dung câu hỏi để tránh giữ dữ liệu cá nhân."""
    logger.info(
        "ai_scope_blocked user=%s action=%s category=%s chars=%d",
        user_code or "?", decision.get("action") or "block",
        decision.get("category") or "ngoai_pham_vi",
        len(question or ""),
    )


def _rate_ok(user_code: str, limit: int = HOURLY_LIMIT) -> bool:
    now = time.time()
    with _calls_lock:
        stamps = [t for t in _calls.get(user_code, []) if now - t < 3600]
        if len(stamps) >= max(1, int(limit or HOURLY_LIMIT)):
            _calls[user_code] = stamps
            return False
        stamps.append(now)
        _calls[user_code] = stamps
        return True


_MOJIBAKE_MARKERS = ("Ã", "Ä", "á»", "áº", "Æ°", "â€", "�")


def repair_mojibake(text: str) -> str:
    """Sửa chuỗi UTF-8 từng bị giải mã Latin-1/Windows-1252.

    Gateway có thể trả SSE/JSON không khai báo charset; requests khi đó
    đoán ISO-8859-1 làm tiếng Việt thành mojibake. Chỉ nhận bản sửa khi
    số dấu hiệu mojibake giảm rõ rệt để không đụng văn bản đúng.
    """
    value = str(text or "")
    before = sum(value.count(marker) for marker in _MOJIBAKE_MARKERS)
    if before < 2:
        return value
    for encoding in ("latin-1", "cp1252"):
        try:
            repaired = value.encode(encoding).decode("utf-8")
        except (UnicodeEncodeError, UnicodeDecodeError):
            continue
        after = sum(repaired.count(marker) for marker in _MOJIBAKE_MARKERS)
        if after < before:
            return repaired
    return value


def _response_text(resp) -> str:
    """Đọc body LLM luôn theo UTF-8, không tin charset gateway khai báo."""
    content = getattr(resp, "content", None)
    if isinstance(content, (bytes, bytearray)):
        return repair_mojibake(bytes(content).decode("utf-8", errors="replace"))
    return repair_mojibake(getattr(resp, "text", "") or "")


def _iter_utf8_lines(resp):
    """Duyệt SSE theo byte và giải mã UTF-8 tường minh từng dòng."""
    for raw_line in resp.iter_lines(decode_unicode=False):
        if isinstance(raw_line, (bytes, bytearray)):
            yield repair_mojibake(
                bytes(raw_line).decode("utf-8", errors="replace"))
        else:
            yield repair_mojibake(raw_line or "")


def _call_google(cfg, provider_cfg, key, system, user_text, timeout=30):
    model = provider_cfg.get("model") or PROVIDERS["google"]["default_model"]
    base = (provider_cfg.get("base_url")
            or PROVIDERS["google"]["default_base_url"]).rstrip("/")
    resp = requests.post(
        f"{base}/models/{model}:generateContent",
        headers={"x-goog-api-key": key, "Content-Type": "application/json"},
        json={
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": user_text}]}],
            "generationConfig": {"temperature": cfg["temperature"],
                                 "maxOutputTokens": 1000},
        },
        timeout=timeout,
    )
    if resp.status_code != 200:
        raise RuntimeError(f"{PROVIDERS[cfg['provider']]['label']} trả HTTP {resp.status_code}")
    data = json.loads(_response_text(resp))
    parts = (((data.get("candidates") or [{}])[0].get("content") or {})
             .get("parts") or [])
    text = repair_mojibake("".join(p.get("text") or "" for p in parts)).strip()
    if not text:
        raise RuntimeError("Google không trả nội dung")
    return text


def _call_openai(cfg, provider_cfg, key, system, user_text, timeout=30):
    meta = PROVIDERS[cfg["provider"]]
    model = provider_cfg.get("model") or meta["default_model"]
    base = (provider_cfg.get("base_url")
            or meta["default_base_url"]).rstrip("/")
    resp = requests.post(
        f"{base}/chat/completions",
        headers={"Authorization": f"Bearer {key}",
                 "Content-Type": "application/json"},
        json={
            "model": model,
            "temperature": cfg["temperature"],
            "max_tokens": 1000,
            "stream": False,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user_text},
            ],
        },
        timeout=timeout,
    )
    label = PROVIDERS[cfg["provider"]]["label"]
    if resp.status_code != 200:
        raise RuntimeError(f"{label} trả HTTP {resp.status_code}")
    text = _parse_openai_text(resp)
    if not text:
        raise RuntimeError(f"{label} không trả nội dung")
    return text


def _parse_openai_text(resp) -> str:
    """Đọc cả JSON thường lẫn SSE (một số gateway trả stream dù đã
    gửi stream=false). Không log nội dung trả lời."""
    raw = _response_text(resp)
    try:
        data = json.loads(raw)
    except Exception:
        data = None
    if isinstance(data, dict):
        return (((data.get("choices") or [{}])[0].get("message") or {})
                .get("content") or "").strip()
    parts = []
    for line in raw.splitlines():
        line = line.strip()
        if not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if payload == "[DONE]":
            break
        try:
            chunk = json.loads(payload)
        except Exception:
            continue
        delta = ((chunk.get("choices") or [{}])[0].get("delta") or {})
        if delta.get("content"):
            parts.append(delta["content"])
    return repair_mojibake("".join(parts)).strip()


def chat(cfg: dict, system: str, user_text: str, timeout=None) -> str:
    provider = cfg["provider"]
    provider_cfg = cfg["providers"][provider]
    key = _effective_key(cfg, provider)
    if not key:
        raise RuntimeError("Chưa gán API key")
    timeout = timeout or cfg.get("timeout_seconds") or 30
    model = provider_cfg.get("model") or PROVIDERS[provider]["default_model"]
    started = time.time()
    try:
        if PROVIDERS[provider]["kind"] == "google":
            text = _call_google(cfg, provider_cfg, key, system,
                                user_text, timeout)
        else:
            text = _call_openai(cfg, provider_cfg, key, system,
                                user_text, timeout)
    except requests.Timeout:
        logger.warning("ai_llm timeout provider=%s model=%s after=%.1fs",
                       provider, model, time.time() - started)
        raise RuntimeError(
            f"{PROVIDERS[provider]['label']} quá thời gian chờ "
            f"({timeout}s)")
    except Exception as exc:
        # Chỉ log provider/model/loại lỗi — không key, không prompt.
        logger.warning("ai_llm error provider=%s model=%s err=%s",
                       provider, model, str(exc)[:160])
        raise
    logger.info("ai_llm ok provider=%s model=%s latency=%.2fs chars=%d",
                provider, model, time.time() - started, len(text))
    return text


def test_connection(cfg: dict, user_code: str) -> dict:
    """Kiểm tra kết nối bằng một câu ngắn; ghi kết quả vào cấu hình."""
    provider = cfg["provider"]
    model = (cfg["providers"][provider].get("model")
             or PROVIDERS[provider]["default_model"])
    result = {
        "ok": False,
        "provider": provider,
        "provider_label": PROVIDERS[provider]["label"],
        "model": model,
        "at": datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S"),
        "by": user_code,
        "message": "",
    }
    try:
        text = chat(cfg, "Bạn là trợ lý kiểm tra kết nối. Trả lời thật ngắn.",
                    "Trả lời đúng một câu: Kết nối LLM Golden Farm OK.",
                    timeout=min(25, cfg.get("timeout_seconds") or 25))
        result["ok"] = True
        result["message"] = text[:200]
    except Exception as exc:  # không bao giờ đưa key vào thông báo lỗi
        result["message"] = str(exc)[:200]
    cfg["last_test"] = result
    save_config(cfg)
    return result


def _stream_google(cfg, provider_cfg, key, system, user_text, timeout=30):
    model = provider_cfg.get("model") or PROVIDERS["google"]["default_model"]
    base = (provider_cfg.get("base_url")
            or PROVIDERS["google"]["default_base_url"]).rstrip("/")
    with requests.post(
        f"{base}/models/{model}:streamGenerateContent",
        params={"alt": "sse"},
        headers={"x-goog-api-key": key, "Content-Type": "application/json"},
        json={
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": user_text}]}],
            "generationConfig": {"temperature": cfg["temperature"],
                                 "maxOutputTokens": 1000},
        },
        timeout=(10, timeout),
        stream=True,
    ) as resp:
        if resp.status_code != 200:
            raise RuntimeError(f"{PROVIDERS[cfg['provider']]['label']} trả HTTP {resp.status_code}")
        for raw_line in _iter_utf8_lines(resp):
            if not raw_line:
                continue
            line = raw_line.strip()
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if not payload or payload == "[DONE]":
                continue
            try:
                data = json.loads(payload)
            except Exception:
                continue
            parts = (((data.get("candidates") or [{}])[0].get("content") or {})
                     .get("parts") or [])
            chunk = "".join(p.get("text") or "" for p in parts)
            if chunk:
                yield repair_mojibake(chunk)


def _stream_openai(cfg, provider_cfg, key, system, user_text, timeout=30):
    meta = PROVIDERS[cfg["provider"]]
    model = provider_cfg.get("model") or meta["default_model"]
    base = (provider_cfg.get("base_url")
            or meta["default_base_url"]).rstrip("/")
    label = meta["label"]
    with requests.post(
        f"{base}/chat/completions",
        headers={"Authorization": f"Bearer {key}",
                 "Content-Type": "application/json"},
        json={
            "model": model,
            "temperature": cfg["temperature"],
            "max_tokens": 1000,
            "stream": True,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user_text},
            ],
        },
        timeout=(10, timeout),
        stream=True,
    ) as resp:
        if resp.status_code != 200:
            raise RuntimeError(f"{label} trả HTTP {resp.status_code}")
        ctype = (resp.headers.get("content-type") or "").lower()
        if "application/json" in ctype:
            text = _parse_openai_text(resp)
            if text:
                yield repair_mojibake(text)
            return
        for raw_line in _iter_utf8_lines(resp):
            if not raw_line:
                continue
            line = raw_line.strip()
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if payload == "[DONE]":
                break
            try:
                chunk = json.loads(payload)
            except Exception:
                continue
            delta = ((chunk.get("choices") or [{}])[0].get("delta") or {})
            piece = delta.get("content")
            if piece:
                yield repair_mojibake(piece)


def _build_grounded_prompts(cfg: dict, question: str, history,
                            draft_answer: str, cards):
    card_lines = []
    rag_budget = 6500
    for card in (cards or [])[:9]:
        bits = [f"- {card.get('title', '')}"]
        for line in (card.get("lines") or [])[:6]:
            bits.append(f"  · {line}")
        rag_chunks = card.get("rag_chunks") or []
        if rag_chunks and rag_budget > 200:
            for ch in rag_chunks[:3]:
                ctext = str(ch.get("text") or "").strip()
                if not ctext:
                    continue
                take = min(len(ctext), 850, rag_budget)
                if take < 40:
                    break
                loc = f"[{ch['locator']}] " if ch.get("locator") else ""
                bits.append(f"  · Trích đoạn {loc}{ctext[:take]}")
                rag_budget -= take
        elif card.get("text"):
            bits.append(f"  · {str(card['text'])[:600]}")
        if card.get("source"):
            bits.append(f"  · Nguồn: {card['source']}")
        card_lines.append("\n".join(bits))
    history_lines = []
    for turn in (history or [])[-12:]:
        who = "Nhân viên" if turn.get("who") == "me" else "Trợ lý"
        text = str(turn.get("text") or "")[:500]
        if text:
            history_lines.append(f"{who}: {text}")

    system = (
        "Bạn là Trợ lý AI nội bộ của Golden Farm (Cánh Đồng Vàng). "
        "Trả lời tiếng Việt tự nhiên, ngắn gọn, đúng trọng tâm.\n"
        "QUY TẮC BẮT BUỘC:\n"
        "- Chỉ dùng dữ liệu thật trong phần DỮ LIỆU TRUY HỒI và TRÍCH ĐOẠN TÀI LIỆU bên dưới. "
        "Tuyệt đối không tự bịa số bán, doanh thu, giá, định lượng "
        "công thức hay điều khoản không có trong dữ liệu.\n"
        "- Giữ nguyên mọi con số, tên sản phẩm/món và nguồn như dữ liệu.\n"
        "- Khi trả lời từ tài liệu nội bộ có trích đoạn (Trang / Sheet / Mục), "
        "hãy trích dẫn rõ tên tài liệu và vị trí (ví dụ: theo **Tên file**, Trang 4).\n"
        "- Nếu dữ liệu chưa đủ để trả lời, nói rõ chưa có dữ liệu và "
        "gợi ý hỏi rõ tên sản phẩm/món/file hơn.\n"
        "- Mở đầu bằng 1-2 câu trả lời thẳng, tự nhiên; sau đó mới "
        "nêu ý chính ngắn gọn và nhắc nguồn dữ liệu.\n"
        "- Trình bày bằng Markdown gọn gàng: dùng **in đậm** cho số liệu/tên chính, "
        "gạch đầu dòng `-` cho ý chính, và bảng Markdown nếu cần so sánh nhiều sản phẩm.\n"
        "- Không lặp nguyên văn toàn bộ thẻ/danh sách dài bên dưới; "
        "thẻ đã hiển thị chi tiết, chỉ tóm tắt và chỉ xuống thẻ.\n"
        "- Không tự nhận có quyền xem dữ liệu ngoài phần được cấp.\n"
        "- Không nêu tên hệ thống nội bộ, nhà cung cấp hay model AI; dùng nhãn dữ liệu nội bộ/dữ liệu bán hàng.\n"
        "- Chỉ hỗ trợ sản phẩm/công thức/tài liệu/công việc Golden Farm; "
        "chủ đề cá nhân hoặc ngoài công ty phải từ chối ngắn gọn."
    )
    if cfg.get("extra_instructions"):
        system += "\nHướng dẫn thêm từ admin: " + cfg["extra_instructions"]

    user_text = (
        (("Lịch sử hội thoại gần nhất:\n" + "\n".join(history_lines) + "\n\n")
         if history_lines else "")
        + f"Câu hỏi hiện tại: {question}\n\n"
        + "DỮ LIỆU TRUY HỒI (bản nháp hệ thống):\n" + draft_answer + "\n\n"
        + ("THẺ KẾT QUẢ:\n" + "\n".join(card_lines) + "\n\n"
           if card_lines else "")
        + "Hãy trả lời câu hỏi dựa đúng dữ liệu trên."
    )
    return system, user_text


def grounded_answer(user_code: str, question: str, history,
                    draft_answer: str, cards) -> dict:
    """
    Diễn đạt lại câu trả lời truy hồi bằng LLM nếu đã bật + có key.
    Trả {"answer", "llm_used", "provider", "model", "llm_note"}.
    Mọi lỗi đều rơi về draft_answer (bản truy hồi cũ).
    """
    cfg = load_config()
    st = status(cfg)
    fallback = {"answer": draft_answer, "llm_used": False,
                "provider": st["provider"], "model": st["model"],
                "llm_note": ""}
    if not cfg["enabled"]:
        fallback["llm_note"] = "LLM chưa bật trong Cài đặt"
        return fallback
    if not st["configured"]:
        fallback["llm_note"] = "Chưa gán API key cho " + st["provider_label"]
        return fallback
    if not _rate_ok(user_code or "?", cfg.get("hourly_limit")):
        fallback["llm_note"] = "Đã chạm hạn mức LLM/giờ, trả bản truy hồi"
        return fallback

    system, user_text = _build_grounded_prompts(
        cfg, question, history, draft_answer, cards)
    try:
        text = chat(cfg, system, user_text)
    except Exception as exc:
        fallback["llm_note"] = "LLM lỗi (" + str(exc)[:120] + "), trả bản truy hồi"
        return fallback
    return {"answer": text, "llm_used": True,
            "provider": st["provider"], "model": st["model"],
            "llm_note": ""}


def stream_grounded_answer(user_code: str, question: str, history,
                           draft_answer: str, cards):
    """
    Generator streaming từng đoạn chữ từ LLM (SSE).
    Yield: ("delta", text_chunk) và kết thúc bằng ("done", result_dict).
    Nếu LLM tắt/chưa cấu hình/lỗi trước khi có nội dung -> tự fallback về draft_answer.
    """
    cfg = load_config()
    st = status(cfg)
    fallback = {"answer": draft_answer, "llm_used": False,
                "provider": st["provider"], "model": st["model"],
                "llm_note": ""}
    if not cfg["enabled"]:
        fallback["llm_note"] = "LLM chưa bật trong Cài đặt"
        yield ("done", fallback)
        return
    if not st["configured"]:
        fallback["llm_note"] = "Chưa gán API key cho " + st["provider_label"]
        yield ("done", fallback)
        return
    if not _rate_ok(user_code or "?", cfg.get("hourly_limit")):
        fallback["llm_note"] = "Đã chạm hạn mức LLM/giờ, trả bản truy hồi"
        yield ("done", fallback)
        return

    provider = cfg["provider"]
    provider_cfg = cfg["providers"][provider]
    key = _effective_key(cfg, provider)
    timeout = cfg.get("timeout_seconds") or 30
    model = provider_cfg.get("model") or PROVIDERS[provider]["default_model"]
    system, user_text = _build_grounded_prompts(
        cfg, question, history, draft_answer, cards)

    started = time.time()
    parts = []
    try:
        stream_fn = (_stream_google if PROVIDERS[provider]["kind"] == "google"
                     else _stream_openai)
        for piece in stream_fn(cfg, provider_cfg, key, system, user_text, timeout):
            parts.append(piece)
            yield ("delta", piece)
    except Exception as exc:
        logger.warning("ai_llm stream error provider=%s model=%s err=%s",
                       provider, model, str(exc)[:160])
        if not parts:
            fallback["llm_note"] = "LLM lỗi (" + str(exc)[:120] + "), trả bản truy hồi"
            yield ("done", fallback)
            return
    full = "".join(parts).strip()
    if not full:
        fallback["llm_note"] = "LLM không trả nội dung, trả bản truy hồi"
        yield ("done", fallback)
        return
    logger.info("ai_llm stream ok provider=%s model=%s latency=%.2fs chars=%d",
                provider, model, time.time() - started, len(full))
    yield ("done", {"answer": full, "llm_used": True,
                    "provider": st["provider"], "model": st["model"],
                    "llm_note": ""})
