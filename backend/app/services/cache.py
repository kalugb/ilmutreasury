"""Redis-backed cache store (doc 06's CacheStore).

- JSON list cache (`get`/`set`) for receipt lists, TTL 300 s, keys
  prefixed `cache:` (matching the doc's `cache:<deptId>:receipts`).
- Binary cache (`get_bytes`/`set_bytes`) for thumbnail bytes, TTL
  86400 s, on a separate non-decoding client — the decoding client
  would corrupt binary values (doc 06 §3.4).
- Graceful degradation: when Redis is unreachable, everything falls
  back to an in-process store so dev keeps working without Docker.
  The cache is a performance layer; nothing depends on it.
"""

import json
import logging
import threading

from bson import json_util

from app.config import _env

logger = logging.getLogger(__name__)

REDIS_URL = _env("REDIS_URL", "redis://localhost:6379/0")
KEY_PREFIX = "cache:"
TTL_LIST = 300
TTL_BYTES = 86400


def key_builder(obj_id: str, name: str) -> str:
    return f"{obj_id}:{name}"


class _InProcessLists:
    """Fallback when Redis is down: TTL'd dict, no size cap."""

    def __init__(self) -> None:
        self._entries: dict[str, tuple[float, str]] = {}
        self._lock = threading.Lock()

    def get(self, key: str) -> str | None:
        import time

        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            expires, payload = entry
            if time.monotonic() > expires:
                del self._entries[key]
                return None
            return payload

    def set(self, key: str, payload: str, ttl: int) -> None:
        import time

        with self._lock:
            self._entries[key] = (time.monotonic() + ttl, payload)

    def pop(self, key: str) -> None:
        with self._lock:
            self._entries.pop(key, None)


class _InProcessBytes:
    """Fallback bytes store: bounded by a 64 MB LRU."""

    BYTE_CAP = 64 * 1024 * 1024

    def __init__(self) -> None:
        self._cap = self.BYTE_CAP
        self._entries: dict[str, bytes] = {}
        self._total = 0
        self._lock = threading.Lock()

    def get(self, key: str) -> bytes | None:
        with self._lock:
            value = self._entries.pop(key, None)
            if value is None:
                return None
            self._entries[key] = value
            return value

    def set(self, key: str, value: bytes) -> None:
        if len(value) > self._cap:
            return
        with self._lock:
            old = self._entries.pop(key, None)
            if old is not None:
                self._total -= len(old)
            while self._total + len(value) > self._cap and self._entries:
                oldest = next(iter(self._entries))
                self._total -= len(self._entries.pop(oldest))
            self._entries[key] = value
            self._total += len(value)

    def pop(self, key: str) -> bytes | None:
        with self._lock:
            value = self._entries.pop(key, None)
            if value is not None:
                self._total -= len(value)
            return value


class CacheStore:
    def __init__(self, redis_url: str | None = REDIS_URL) -> None:
        self._redis = None
        self._redis_bytes = None
        self._redis_url = redis_url
        self._redis_failed = False
        self._lists_fallback = _InProcessLists()
        self._bytes_fallback = _InProcessBytes()
        self._lock = threading.Lock()

    def _clients(self):
        """Lazily build the two Redis clients (text + binary).

        Sets _redis_failed once; a failed client is never retried in
        this process (restarting the backend reconnects).
        """
        if self._redis is not None or self._redis_failed:
            return self._redis, self._redis_bytes
        with self._lock:
            if self._redis is not None or self._redis_failed:
                return self._redis, self._redis_bytes
            if not self._redis_url:
                self._redis_failed = True
                logger.warning("REDIS_URL not set; cache falls back to in-process")
                return None, None
            try:
                import redis as redis_lib

                self._redis = redis_lib.Redis.from_url(
                    self._redis_url,
                    decode_responses=True,
                    socket_connect_timeout=2,
                    socket_timeout=2,
                )
                self._redis.ping()
                # Separate binary client: decode_responses=True would
                # corrupt thumbnail bytes (doc 06 §3.4).
                self._redis_bytes = redis_lib.Redis.from_url(
                    self._redis_url,
                    decode_responses=False,
                    socket_connect_timeout=2,
                    socket_timeout=2,
                )
                logger.info("Cache connected to Redis at %s", self._redis_url)
            except Exception as exc:
                logger.warning(
                    "Redis unavailable (%s); cache falls back to in-process",
                    type(exc).__name__,
                )
                self._redis = None
                self._redis_bytes = None
                self._redis_failed = True
        return self._redis, self._redis_bytes

    def _full_key(self, key: str) -> str:
        return f"{KEY_PREFIX}{key}"

    def get(self, key: str) -> list | None:
        client, _ = self._clients()
        full = self._full_key(key)
        try:
            payload = client.get(full) if client else self._lists_fallback.get(full)
        except Exception:
            logger.warning("Redis get failed; treating as miss", exc_info=True)
            payload = None
        if payload is None:
            return None
        try:
            return json.loads(payload, object_hook=json_util.object_hook)
        except ValueError:
            return None

    def set(self, key: str, value: list, ttl: int = TTL_LIST) -> None:
        try:
            payload = json.dumps(value, default=json_util.default)
        except (TypeError, ValueError):
            return
        client, _ = self._clients()
        full = self._full_key(key)
        try:
            if client:
                client.setex(full, ttl, payload)
            else:
                self._lists_fallback.set(full, payload, ttl)
        except Exception:
            logger.warning("Redis set failed; dropping cache write", exc_info=True)

    def delete(self, key: str) -> None:
        client, _ = self._clients()
        full = self._full_key(key)
        try:
            if client:
                client.delete(full)
            else:
                self._lists_fallback.pop(full)
        except Exception:
            logger.warning("Redis delete failed", exc_info=True)

    def get_bytes(self, key: str) -> bytes | None:
        _, client = self._clients()
        full = self._full_key(key)
        try:
            if client:
                return client.get(full)
            return self._bytes_fallback.get(full)
        except Exception:
            logger.warning("Redis bytes get failed; treating as miss", exc_info=True)
            return None

    def set_bytes(self, key: str, value: bytes, ttl: int = TTL_BYTES) -> None:
        _, client = self._clients()
        full = self._full_key(key)
        try:
            if client:
                client.setex(full, ttl, value)
            else:
                self._bytes_fallback.set(full, value)
        except Exception:
            logger.warning("Redis bytes set failed; dropping cache write", exc_info=True)


store = CacheStore()
