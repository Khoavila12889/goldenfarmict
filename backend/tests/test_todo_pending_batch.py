"""Multiple-edit batch: một Submit gộp nhiều thay đổi của một project."""

from app.routers.todos import _merge_pending_payload


def test_submit_batches_two_subtasks_and_status():
    payload = {
        "status": "in_progress",
        "subtasks": [
            {"title": "Việc nhỏ 1", "is_completed": 1},
            {"title": "Việc nhỏ 2", "is_completed": 1},
            {"title": "Việc nhỏ 3", "is_completed": 0},
        ],
    }
    merged = _merge_pending_payload({}, payload, {"status", "subtasks"})
    assert merged == payload


def test_editing_while_pending_keeps_other_changes():
    existing = {"title": "Tên mới", "subtasks": [{"title": "A", "is_completed": 1}]}
    merged = _merge_pending_payload(
        existing,
        {"subtasks": [{"title": "A", "is_completed": 1},
                      {"title": "B", "is_completed": 1}]},
        {"subtasks"},
    )
    assert merged["title"] == "Tên mới"
    assert [s["is_completed"] for s in merged["subtasks"]] == [1, 1]


def test_reverting_one_field_removes_only_that_field():
    existing = {"status": "completed", "subtasks": [{"title": "A", "is_completed": 1}]}
    # Submit lại với subtasks đã về đúng bản gốc (diff rỗng cho subtasks),
    # trạng thái chờ duyệt vẫn phải giữ.
    merged = _merge_pending_payload(existing, {}, {"subtasks"})
    assert merged == {"status": "completed"}


def test_reverting_everything_cancels_pending():
    existing = {"status": "completed", "subtasks": [{"title": "A", "is_completed": 1}]}
    assert _merge_pending_payload(existing, {}, {"status", "subtasks"}) == {}
