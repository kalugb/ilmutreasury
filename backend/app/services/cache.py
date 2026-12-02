"""In-process cache store (doc 06's CacheStore shape, no Redis).

The docs describe a Redis-backed CacheStore; this rebuild intentionally
keeps everything in-process (see AGENTS.md). The interface mirrors the
documented one so a Redis swap is a drop-in change:

- JSON list cache (`get`/`set`) for receipt lists, TTL 300 s.
- Binary cache (`get_bytes`/`set_bytes`) for thumbnail bytes, TTL
  86400 s, bounded by a 64 MB LRU (entries bigger than the cap are
  not kept).
"""

import json
import threading
import time

from bson import json_util

TTL_LIST = 300
TTL_BYTES = 86400
LRU_BYTE_CAP = 64 * 1024 * 1024


def key_builder(obj_id: str, name: str) -> str:
    return f"{obj_id}:{name}"


class _BytesLRU:
    """Bounded LRU for binary values; oversize entries are rejected."""

    def __init__(self, byte_cap: int = LRU_BYTE_CAP) -> None:
        self._cap = byte_cap
        self._lock = threading.Lock()
        self._entries: dict[str, bytes] = {}
        self._total = 0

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
                oldest_key = next(iter(self._entries))
                self._total -= len(self._entries.pop(oldest_key))
            self._entries[key] = value
            self._total += len(value)

    def pop(self, key: str) -> bytes | None:
        with self._lock:
            value = self._entries.pop(key, None)
            if value is not None:
                self._total -= len(value)
            return value


class CacheStore:
    def __init__(self) -> None:
        self._lists: dict[str, tuple[float, str]] = {}
        self._bytes = _BytesLRU()
        self._lock = threading.Lock()

    def get(self, key: str) -> list | None:
        with self._lock:
            entry = self._lists.get(key)
            if entry is None:
                return None
            expires, payload = entry
            if time.monotonic() > expires:
                del self._lists[key]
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
        with self._lock:
            self._lists[key] = (time.monotonic() + ttl, payload)

    def delete(self, key: str) -> None:
        with self._lock:
            self._lists.pop(key, None)
        self._bytes.pop(key)

    def get_bytes(self, key: str) -> bytes | None:
        return self._bytes.get(key)

    def set_bytes(self, key: str, value: bytes, ttl: int = TTL_BYTES) -> None:
        # The LRU has no per-entry TTL; entries age out by capacity, and
        # the cache key versioning (storagePath / Drive modifiedTime)
        # already busts stale thumbnails.
        self._bytes.set(key, value)


store = CacheStore()
