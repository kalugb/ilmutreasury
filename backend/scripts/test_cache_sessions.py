"""Checks for the Redis-backed cache and session stores.

Verifies cache roundtrips (JSON + bytes), session issue/lookup/revoke
through Redis, restart-resilience (fallback dict cleared, Redis key
still valid), and graceful fallback when Redis is unreachable.

Run from backend/: uv run python -m scripts.test_cache_sessions
"""

import sys

from app.services import cache, users

passed = []
failed = []


def check(label, condition, extra=""):
    if condition:
        passed.append(label)
    else:
        failed.append((label, extra))
        print(f"FAIL: {label} {extra}")


redis_ok = users._client() is not None
cache_ok = cache.store._clients()[0] is not None
print(f"redis sessions: {'up' if redis_ok else 'FALLBACK'}; cache: {'up' if cache_ok else 'FALLBACK'}")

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

# --- sessions ---------------------------------------------------------------

token = users.issue_session("user_x")
check("token issued", bool(token))
check("lookup works", users.user_key_for_token(token) == "user_x")

# Restart resilience: clear the in-process fallback; with Redis up the
# lookup must still succeed.
users._sessions.clear()
check(
    "session survives restart-simulation",
    users.user_key_for_token(token) == "user_x",
)

users.revoke_session(token)
check("revoked session lookup None", users.user_key_for_token(token) is None)
check("unknown token None", users.user_key_for_token("nope") is None)
check("None token None", users.user_key_for_token(None) is None)

# Redis key shape / TTL sanity when Redis is up.
if redis_ok:
    token2 = users.issue_session("user_y")
    ttl = users._client().ttl(users._full_key(token2))
    check("session TTL ~7 days", 0 < ttl <= users.SESSION_TTL_SECONDS, str(ttl))
    stored_value = users._client().get(users._full_key(token2))
    check("redis value is userKey", stored_value == "user_y", repr(stored_value))
    users.revoke_session(token2)
    check("redis key removed", users._client().get(users._full_key(token2)) is None)

# --- fallback (Redis unreachable) ------------------------------------------

fallback_cache = cache.CacheStore("redis://localhost:9/0")  # dead port
fallback_cache._clients()  # triggers the failed-init path
check("fallback cache still works", (fallback_cache.set("k", [1]), fallback_cache.get("k") == [1])[1])
fallback_cache.delete("k")
check("fallback cache delete", fallback_cache.get("k") is None)

import app.services.users as users_mod

saved_redis, saved_failed = users_mod._redis, users_mod._redis_failed
saved_url = users_mod.REDIS_URL
users_mod._redis = None
users_mod._redis_failed = False
users_mod.REDIS_URL = "redis://localhost:9/0"
try:
    t = users_mod.issue_session("user_z")
    check("fallback session issued", users_mod.user_key_for_token(t) == "user_z")
    users_mod.revoke_session(t)
    check("fallback session revoked", users_mod.user_key_for_token(t) is None)
finally:
    users_mod._redis = saved_redis
    users_mod._redis_failed = saved_failed
    users_mod.REDIS_URL = saved_url

print(f"\n{len(passed)} passed, {len(failed)} failed")
if failed:
    sys.exit(1)
