"""Rate-limit dùng chung 2 worker qua Redis (fixed window, fail-open).

Redis lỗi/không cấu hình -> cho qua (không chặn nhân viên vì hạ tầng phụ).
Ngưỡng đặt ở nơi gọi; counter theo user, cửa sổ 60s mặc định.
"""
import logging
import os
import time

log = logging.getLogger("rate_limit")
_client = None
_client_failed_at = 0.0


def _redis():
    global _client, _client_failed_at
    if _client is not None:
        return _client
    if time.time() - _client_failed_at < 30:
        return None
    url = (os.environ.get("CHAT_REDIS_URL") or os.environ.get("REDIS_URL") or "").strip()
    if not url:
        return None
    try:
        import redis
        _client = redis.from_url(url, decode_responses=True,
                                 socket_connect_timeout=0.3, socket_timeout=0.3)
        _client.ping()
        return _client
    except Exception as exc:
        log.warning("rate_limit redis unavailable (fail-open): %s", exc)
        _client = None
        _client_failed_at = time.time()
        return None


def allow(key: str, limit: int, window_sec: int = 60) -> bool:
    """True nếu còn trong ngưỡng. Fail-open khi Redis lỗi."""
    r = _redis()
    if r is None:
        return True
    try:
        bucket = int(time.time()) // max(1, window_sec)
        redis_key = f"ratelimit:{key}:{bucket}"
        pipe = r.pipeline()
        pipe.incr(redis_key)
        pipe.expire(redis_key, window_sec + 5)
        count = pipe.execute()[0]
        return int(count) <= limit
    except Exception as exc:
        log.warning("rate_limit check failed (fail-open): %s", exc)
        return True
