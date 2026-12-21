import asyncio
import json
import os
import uuid
from threading import Lock

_subscribers = set()
_lock = Lock()
_loop: asyncio.AbstractEventLoop | None = None
_worker_id = uuid.uuid4().hex
_redis_task = None


def init(loop: asyncio.AbstractEventLoop):
    global _loop, _redis_task
    _loop = loop
    url = os.environ.get("CHAT_REDIS_URL") or os.environ.get("REDIS_URL")
    if url and (_redis_task is None or _redis_task.done()):
        _redis_task = loop.create_task(_redis_listener(url))

async def _redis_listener(url):
    try:
        import redis.asyncio as aioredis
        client = aioredis.from_url(url, decode_responses=True)
        pubsub = client.pubsub(); await pubsub.subscribe("gf:events")
        async for raw in pubsub.listen():
            if raw.get("type") != "message": continue
            env = json.loads(raw["data"])
            if env.get("origin") == _worker_id: continue
            await publish(env["event"], env["data"], _cluster=False)
    except Exception:
        pass


def subscribe():
    q: asyncio.Queue = asyncio.Queue()
    with _lock:
        _subscribers.add(q)
    return q


def unsubscribe(q):
    with _lock:
        _subscribers.discard(q)


async def publish(event: str, data: dict, _cluster: bool = True):
    payload = f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
    dead = []
    with _lock:
        for q in _subscribers:
            try:
                q.put_nowait(payload)
            except asyncio.QueueFull:
                dead.append(q)
    with _lock:
        for q in dead:
            _subscribers.discard(q)
    if _cluster:
        url = os.environ.get("CHAT_REDIS_URL") or os.environ.get("REDIS_URL")
        if url:
            try:
                import redis.asyncio as aioredis
                client = aioredis.from_url(url, decode_responses=True, socket_timeout=2)
                await client.publish("gf:events", json.dumps({"origin": _worker_id, "event": event, "data": data}, ensure_ascii=False))
                await client.close()
            except Exception:
                pass


def publish_sync(event: str, data: dict):
    if _loop is None or not _loop.is_running():
        return
    asyncio.run_coroutine_threadsafe(publish(event, data), _loop)


async def event_generator(heartbeat_sec: float = 20.0):
    """Yield SSE payloads. Comment pings keep proxies/browsers from dropping idle connections."""
    q = subscribe()
    try:
        while True:
            try:
                msg = await asyncio.wait_for(q.get(), timeout=heartbeat_sec)
                yield msg
            except asyncio.TimeoutError:
                yield ": ping\n\n"
    except asyncio.CancelledError:
        pass
    finally:
        unsubscribe(q)
