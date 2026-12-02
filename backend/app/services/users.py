"""Session-cookie identity for the treasurer API.

A signed-in user is identified by a `session` cookie. This module turns
that cookie into the owner identity used by every organization-scoped
route. The users collection is not part of doc 03's rebuild scope, so
the session token is mapped through the same `userKey` field the
original system stored on user documents.

Sessions live in Redis (`session:<token>` -> userKey, 7-day TTL with
sliding refresh), so a backend restart no longer invalidates cookies.
When Redis is unreachable the module falls back to the in-process dict
(dev keeps working without Docker; sessions then die with the process).
"""

import secrets
import threading

from fastapi import Cookie, HTTPException, status
from fastapi.concurrency import run_in_threadpool

from app.config import _env

USERS_COLLECTION = "user"
SESSION_COOKIE = "session"

SESSION_TTL_SECONDS = 7 * 24 * 3600
KEY_PREFIX = "session:"

REDIS_URL = _env("REDIS_URL", "redis://localhost:6379/0")

# In-process fallback: cookie token -> userKey.
_sessions: dict[str, str] = {}
_redis_failed = False
_redis = None
_lock = threading.Lock()


def _client():
    """Lazily build the Redis client; None (with fallback) when down.

    A failed connection is not retried in this process — restarting
    the backend reconnects.
    """
    global _redis, _redis_failed
    if _redis is not None or _redis_failed:
        return _redis
    with _lock:
        if _redis is not None or _redis_failed:
            return _redis
        if not REDIS_URL:
            _redis_failed = True
            return None
        try:
            import redis as redis_lib

            client = redis_lib.Redis.from_url(
                REDIS_URL,
                decode_responses=True,
                socket_connect_timeout=2,
                socket_timeout=2,
            )
            client.ping()
            _redis = client
        except Exception:
            import logging

            logging.getLogger(__name__).warning(
                "Redis unavailable; sessions fall back to in-process "
                "(lost on restart)"
            )
            _redis = None
            _redis_failed = True
    return _redis


def _full_key(token: str) -> str:
    return f"{KEY_PREFIX}{token}"


def issue_session(user_key: str) -> str:
    token = secrets.token_urlsafe(32)
    client = _client()
    try:
        if client:
            client.setex(_full_key(token), SESSION_TTL_SECONDS, user_key)
            return token
    except Exception:
        pass
    _sessions[token] = user_key
    return token


def revoke_session(token: str) -> None:
    client = _client()
    try:
        if client:
            client.delete(_full_key(token))
    except Exception:
        pass
    _sessions.pop(token, None)


def user_key_for_token(token: str | None) -> str | None:
    if not token:
        return None
    client = _client()
    if client:
        try:
            user_key = client.get(_full_key(token))
            if user_key:
                # Sliding expiry: every successful lookup refreshes
                # the 7-day window.
                client.expire(_full_key(token), SESSION_TTL_SECONDS)
                return user_key
            return None
        except Exception:
            pass
    return _sessions.get(token)


async def get_current_user(
    session: str | None = Cookie(default=None, alias=SESSION_COOKIE),
) -> dict:
    """Resolve the session cookie into a user document, or 401."""
    from app.main import app

    user_key = await run_in_threadpool(user_key_for_token, session)
    if user_key is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not signed in",
        )
    mongo = app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database not available",
        )
    user = await mongo.read(USERS_COLLECTION, {"userKey": user_key})
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not signed in",
        )
    return user


async def current_owner_id(
    session: str | None = Cookie(default=None, alias=SESSION_COOKIE),
) -> str:
    """The owner identity for every organization-scoped route."""
    user = await get_current_user(session)
    return user["userKey"]
