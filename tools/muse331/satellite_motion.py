"""satellite.py /api/web/check and face branch of /api/web/salary."""
def verify_session_face(body, session_code, post_identify):
    code = str(session_code)
    if body.get("challenge", "passive") != "passive":
        return {"error": "Chưa thấy người thật. Giữ mặt trong khung rồi thử lại."}, 422
    payload = {"code": code, "images": body.get("images"), "challenge": "passive"}
    # post_identify returns (HTTP status, JSON dict) with the internal auth header.
    status, ident = post_identify(payload)
    if status != 200:
        return {"error": ident.get("message") or "Chưa xác thực được khuôn mặt."}, status
    if ident.get("live") is not True or ident.get("ok") is not True:
        return {"error": "Chưa thấy người thật. Giữ mặt trong khung rồi thử lại."}, 422
    if str(ident.get("code") or "") != code:
        return {"error": "Khuôn mặt không khớp tài khoản đang đăng nhập."}, 403
    return ident, 200
