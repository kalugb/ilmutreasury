"""Session-cookie identity for the treasurer API.

A signed-in user is identified by a `session` cookie. This module turns
that cookie into the owner identity used by every organization-scoped
route. The users collection is not part of doc 03's rebuild scope, so
the session token is mapped through the same `userKey` field the
original system stored on user documents.
"""

import secrets

from fastapi import Cookie, HTTPException, status

USERS_COLLECTION = "user"
SESSION_COOKIE = "session"

# In-memory session store: cookie token -> userKey. Survives for the
# process lifetime, which matches the original session-cookie flow.
_sessions: dict[str, str] = {}


def issue_session(user_key: str) -> str:
    token = secrets.token_urlsafe(32)
    _sessions[token] = user_key
    return token


def revoke_session(token: str) -> None:
    _sessions.pop(token, None)


def user_key_for_token(token: str | None) -> str | None:
    if not token:
        return None
    return _sessions.get(token)


async def get_current_user(
    session: str | None = Cookie(default=None, alias=SESSION_COOKIE),
) -> dict:
    """Resolve the session cookie into a user document, or 401."""
    from app.main import app

    user_key = user_key_for_token(session)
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
