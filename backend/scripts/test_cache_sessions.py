"""Checks for the Redis-backed cache store.

Session storage moved to Supabase GoTrue tokens in httpOnly cookies
(doc 01), so only the cache remains to verify here: JSON + bytes
roundtrips, Mongo-type round-trips, and graceful fallback when Redis is
unreachable.

Run from backend/: uv run python -m scripts.test_cache_sessions
"""

import sys

from app.services import cache

passed = []
failed = []


def check(label, condition, extra=""):
    if condition:
        passed.append(label)
    else:
        failed.append((label, extra))
        print(f"FAIL: {label} {extra}")


cache_ok = cache.store._clients()[0] is not None
print(f"cache: {'up' if cache_ok else 'FALLBACK'}")

# --- cache ----------------------------------------------------------------

store = cache.store
store.delete("testorg:receipts")
check("cache miss returns None", store.get(cache.key_builder("testorg", "receipts")) is None)

rows = [{"receiptAmount": 12.5, "label": None}]
store.set(cache.key_builder("testorg", "receipts"), rows)
got = store.get(cache.key_builder("testorg", "receipts"))
check("cache roundtrip", got == rows, repr(got)[:120])

store.delete(cache.key_builder("testorg", "receipts"))
check("cache delete", store.get(cache.key_builder("testorg", "receipts")) is None)

blob = bytes(range(256)) * 64
store.set_bytes(cache.key_builder("thumbid", "thumb:v1"), blob)
check("bytes roundtrip", store.get_bytes(cache.key_builder("thumbid", "thumb:v1")) == blob)
store.delete(cache.key_builder("thumbid", "thumb:v1"))
check("bytes delete", store.get_bytes(cache.key_builder("thumbid", "thumb:v1")) is None)

# json_util round-trips Mongo types (datetime inside docs).
import datetime

dated = [{"createdAt": datetime.datetime(2026, 1, 2, 3, 4, 5)}]
store.set(cache.key_builder("testorg", "receipts"), dated)
check("datetime roundtrip", store.get(cache.key_builder("testorg", "receipts")) == dated)
store.delete(cache.key_builder("testorg", "receipts"))

# --- fallback (Redis unreachable) ------------------------------------------

fallback_cache = cache.CacheStore("redis://localhost:9/0")  # dead port
fallback_cache._clients()  # triggers the failed-init path
check("fallback cache still works", (fallback_cache.set("k", [1]), fallback_cache.get("k") == [1])[1])
fallback_cache.delete("k")
check("fallback cache delete", fallback_cache.get("k") is None)

print(f"\n{len(passed)} passed, {len(failed)} failed")
if failed:
    sys.exit(1)
