# -*- coding: utf-8 -*-
"""Giới hạn phạm vi công ty cho Trợ lý AI GoldenFarmICT."""
import pytest

from app.core import ai_llm
from app.routers import bot_demo


CFG = {
    **ai_llm.DEFAULTS,
    "company_scope_enabled": True,
    "company_scope_refusal": ai_llm.DEFAULT_SCOPE_REFUSAL,
}


@pytest.mark.parametrize("question", [
    "Giá sirô mojito bao nhiêu?",
    "Công thức trà đào dưa lưới",
    "Sản phẩm bán nhiều nhất 90 ngày?",
    "Tìm tài liệu quy trình chấm công",
    "Đơn hàng hôm nay doanh thu bao nhiêu?",
    "Phiếu lương tháng này xem ở đâu?",
    "Đặt phòng họp ngày mai thế nào?",
    "Trà đào",
])
def test_company_questions_allowed(question):
    decision = ai_llm.classify_company_scope(question, [], CFG)
    assert decision["allowed"] is True


@pytest.mark.parametrize("question,category", [
    ("Kể chuyện cười cho tôi", "giai_tri"),
    ("Tư vấn đầu tư chứng khoán cá nhân", "dau_tu_ca_nhan"),
    ("Giải bài tập toán lớp 5", "hoc_tap_ca_nhan"),
    ("Thời tiết hôm nay thế nào?", "kien_thuc_chung"),
    ("Viết CV xin việc giúp tôi", "viet_ho_ca_nhan"),
    ("Tư vấn sức khỏe cá nhân của tôi", "doi_song_ca_nhan"),
])
def test_personal_questions_blocked(question, category):
    decision = ai_llm.classify_company_scope(question, [], CFG)
    assert decision == {
        "allowed": False, "action": "block", "category": category}


def test_ambiguous_request_asks_clarification():
    decision = ai_llm.classify_company_scope(
        "Viết giúp tôi một đoạn văn thật hay", [], CFG)
    assert decision["allowed"] is False
    assert decision["action"] == "clarify"


def test_company_follow_up_allowed_but_personal_switch_blocked():
    history = [
        {"who": "bot", "text": "Chào anh/chị, em là trợ lý Golden Farm."},
        {"who": "me", "text": "Giá sirô mojito bao nhiêu?"},
        {"who": "bot", "text": "Giá theo quy cách ở thẻ bên dưới."},
    ]
    assert ai_llm.classify_company_scope(
        "Còn loại 1 lít thì sao?", history, CFG)["allowed"] is True
    assert ai_llm.classify_company_scope(
        "Kể chuyện cười đi", history, CFG)["allowed"] is False


def test_scope_can_be_disabled_by_admin_config():
    cfg = {**CFG, "company_scope_enabled": False}
    assert ai_llm.classify_company_scope(
        "Kể chuyện cười cho tôi", [], cfg)["allowed"] is True


def test_old_config_defaults_scope_on(tmp_path, monkeypatch):
    path = tmp_path / "config.json"
    path.write_text('{"enabled": true}', encoding="utf-8")
    monkeypatch.setattr(ai_llm, "CONFIG_PATH", path)
    cfg = ai_llm.load_config()
    assert cfg["company_scope_enabled"] is True
    assert cfg["company_scope_refusal"] == ai_llm.DEFAULT_SCOPE_REFUSAL
    public = ai_llm.public_config(cfg)
    assert public["company_scope_enabled"] is True


def test_blocked_ask_never_retrieves_or_calls_llm(monkeypatch):
    monkeypatch.setattr(
        bot_demo, "verify_session",
        lambda *args: {"user_code": "10135", "user_role": "admin"})

    def forbidden(*args, **kwargs):
        raise AssertionError("blocked question reached retrieval/LLM")

    monkeypatch.setattr(bot_demo, "_sales_answer", forbidden)
    monkeypatch.setattr(bot_demo, "_search_products", forbidden)
    monkeypatch.setattr(bot_demo, "_search_website_recipes", forbidden)
    monkeypatch.setattr(bot_demo, "_search_ncud", forbidden)
    monkeypatch.setattr(bot_demo, "_search_documents", forbidden)
    monkeypatch.setattr(ai_llm, "grounded_answer", forbidden)
    monkeypatch.setattr(ai_llm, "chat", forbidden)

    result = bot_demo.bot_demo_ask(
        {"question": "Tư vấn đầu tư chứng khoán cá nhân", "history": []})
    assert result["scope"]["allowed"] is False
    assert result["cards"] == []
    assert result["searched"] == []
    assert result["llm"]["used"] is False
    assert "Golden Farm" in result["answer"]


def test_allowed_sales_question_keeps_existing_permission_path(monkeypatch):
    monkeypatch.setattr(
        bot_demo, "verify_session",
        lambda *args: {"user_code": "10135", "user_role": "admin"})
    monkeypatch.setattr(
        bot_demo, "_sales_answer",
        lambda *args: ("Số bán thật", [], ["ITG"]))
    monkeypatch.setattr(
        ai_llm, "grounded_answer",
        lambda *args: {
            "answer": "Số bán thật", "llm_used": True,
            "provider": "goldenfarm", "model": "ag/gemini-3-flash",
            "llm_note": "",
        })
    result = bot_demo.bot_demo_ask(
        {"question": "Sản phẩm bán nhiều nhất 90 ngày?", "history": []})
    assert result["scope"]["allowed"] is True
    assert result["answer"] == "Số bán thật"
    assert bot_demo._sales_allowed({"user_role": "admin"}) is True
