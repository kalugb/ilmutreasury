"""The identity seam (doc 01 §1): turning an HTTP request into a user.

`get_current_user` verifies the `sb_access` cookie (Supabase ES256 JWT)
and loads the Mongo profile by `authId`. Every other router depends on
it (or `current_owner_id`) and ignores any client-sent user id.

The owner identity stays this repo's `userKey` string (the foreign key
on every existing org-scoped document). New accounts get
`userKey = str(ObjectId())`; the first real account claims the legacy
dev user (userKey "1") when CLAIM_LEGACY_USER is true.
"""

from datetime import datetime

from bson import ObjectId
from fastapi import Cookie, HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool

from app.config import _env
from app.services import auth as auth_service
from app.services.mongodb.mongodb_ops import MongoService

USERS_COLLECTION = "user"

LEGACY_USER_KEY = "1"

CLAIM_LEGACY_USER = (_env("CLAIM_LEGACY_USER", "true") or "").strip().lower() != "false"


async def ensure_indexes(db) -> None:
    db[USERS_COLLECTION].create_index("authId", unique=True)
    db[USERS_COLLECTION].create_index("username", unique=True)
    db[USERS_COLLECTION].create_index("email", unique=True)


def public(user: dict) -> dict:
    return {
        "userKey": user.get("userKey"),
        "username": user.get("username"),
        "displayName": user.get("displayName"),
        "email": user.get("email"),
    }


async def unique_username(db, base: str) -> str:
    """A free username: sanitized base, suffix 1,2,... until free."""
    import re

    cleaned = re.sub(r"[^a-z0-9_.]", "", base.lower())[:24]
    if len(cleaned) < 3:
        cleaned = "0" * (3 - len(cleaned)) + cleaned
    candidate = cleaned
    n = 0
    while True:
        if await run_in_threadpool(
            db[USERS_COLLECTION].find_one, {"username": candidate}
        ) is None:
            return candidate
        n += 1
        candidate = f"{cleaned}{n}"


def _now() -> datetime:
    # Naive UTC: pymongo round-trips datetimes as naive UTC.
    return datetime.utcnow()


async def get_or_create_legacy(db) -> dict:
    """The placeholder dev user (userKey "1") — owns all pre-auth data."""
    doc = await run_in_threadpool(
        db[USERS_COLLECTION].find_one, {"userKey": LEGACY_USER_KEY}
    )
    if doc is not None:
        return doc
    doc = {
        "userKey": LEGACY_USER_KEY,
        "username": "daniel",
        "displayName": "Daniel Yong",
        "email": "daniel@localhost",
        "createdAt": _now(),
        "updatedAt": _now(),
    }
    await run_in_threadpool(db[USERS_COLLECTION].insert_one, doc)
    return doc


async def _claim_legacy_user(
    db, auth_id: str, username: str, email: str, provider: str,
    email_verified: bool, display_name: str,
) -> dict | None:
    """First account to sign in keeps _id, userKey "1" and all data.

    The filter needs no authId, so only one claim is ever possible.
    """
    await get_or_create_legacy(db)
    pipeline = [
        {
            "$set": {
                "authId": auth_id,
                "username": username,
                "email": email,
                "authProvider": provider,
                "emailVerified": email_verified,
                "displayName": {
                    "$cond": [
                        {"$gt": [{"$ifNull": ["$displayName", ""]}, ""]},
                        "$displayName",
                        display_name,
                    ]
                },
                "updatedAt": "$$NOW",
                "lastSeenAt": "$$NOW",
            }
        }
    ]
    return await run_in_threadpool(
        db[USERS_COLLECTION].find_one_and_update,
        {"userKey": LEGACY_USER_KEY, "authId": {"$exists": False}},
        pipeline,
    )


async def create_account(
    mongo: MongoService,
    session_user: dict,
    provider: str,
    email_verified: bool,
    username: str | None = None,
    display_name: str | None = None,
) -> dict:
    """Insert (or legacy-claim) the profile for a GoTrue user.

    Raises DuplicateKeyError when the username/email is already taken.
    """
    auth_id = session_user["id"]
    email = (session_user.get("email") or "").lower()
    if username is None:
        username = await unique_username(mongo.db, email.split("@")[0])
    if display_name is None:
        display_name = (
            (session_user.get("user_metadata") or {}).get("full_name")
            or (session_user.get("user_metadata") or {}).get("name")
            or username
        )

    if CLAIM_LEGACY_USER:
        claimed = await _claim_legacy_user(
            mongo.db, auth_id, username, email, provider, email_verified, display_name
        )
        if claimed is not None:
            return claimed

    doc = {
        "_id": ObjectId(),
        "userKey": None,  # set below
        "authId": auth_id,
        "authProvider": provider,
        "username": username,
        "email": email,
        "emailVerified": email_verified,
        "displayName": display_name,
        "createdAt": _now(),
        "updatedAt": _now(),
        "lastSeenAt": _now(),
    }
    doc["userKey"] = str(doc["_id"])
    await run_in_threadpool(mongo.db[USERS_COLLECTION].insert_one, doc)
    return doc


async def ensure_account(
    mongo: MongoService, session_user: dict, provider: str
) -> dict:
    """The profile for an authenticated GoTrue user, created on first sight."""
    doc = await run_in_threadpool(
        mongo.db[USERS_COLLECTION].find_one, {"authId": session_user["id"]}
    )
    if doc is not None:
        return doc
    if CLAIM_LEGACY_USER:
        email = (session_user.get("email") or "").lower()
        claimed = await _claim_legacy_user(
            mongo.db,
            session_user["id"],
            await unique_username(mongo.db, email.split("@")[0]),
            email,
            provider,
            True,
            email.split("@")[0],
        )
        if claimed is not None:
            return claimed
    return await create_account(mongo, session_user, provider, True)


async def mark_email_verified(db, email: str) -> None:
    await run_in_threadpool(
        db[USERS_COLLECTION].update_one,
        {"email": email, "emailVerified": False},
        {"$set": {"emailVerified": True, "updatedAt": _now()}},
    )


async def get_current_user(
    request: Request,
    sb_access: str | None = Cookie(default=None, alias="sb_access"),
) -> dict:
    """Verify the access token and load the profile, or 401/403/503."""
    from app.main import app

    if not sb_access:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Not signed in"
        )
    try:
        claims = await run_in_threadpool(auth_service.verify_token, sb_access)
    except auth_service.HTTPServiceUnavailable:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Sign-in service unavailable",
        )
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Not signed in"
        )
    request.state.claims = claims

    mongo: MongoService | None = app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database not available",
        )
    user = await run_in_threadpool(
        mongo.db[USERS_COLLECTION].find_one, {"authId": claims["sub"]}
    )
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Not signed in"
        )
    if user.get("status", "active") != "active":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="This account is disabled"
        )
    if user.get("emailVerified") is False:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Verify your email to continue.",
        )
    return user


async def current_owner_id(
    request: Request,
    sb_access: str | None = Cookie(default=None, alias="sb_access"),
) -> str:
    """The owner identity for every organization-scoped route."""
    user = await get_current_user(request, sb_access)
    return user["userKey"]
