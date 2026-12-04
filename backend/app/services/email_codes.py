"""One-time 6-digit email codes (doc 01 §5).

Codes are stored as HMAC-SHA256 hashes in the `emailCodes` collection;
one live code per (email, purpose). Attempts are incremented atomically
so parallel guesses cannot exceed the limit.
"""

import hmac
import hashlib
import secrets
from datetime import datetime, timedelta

from fastapi import HTTPException, status

from app.config import _env

CODES_COLLECTION = "emailCodes"
TTL_MINUTES = 10
MAX_ATTEMPTS = 5
RESEND_SECONDS = 60
BAD_CODE = "That code is wrong or has expired."

_KEY = _env("TOKEN_ENCRYPTION_KEY")


class CodesNotConfigured(Exception):
    pass


def _hash(email: str, purpose: str, code: str) -> str:
    if not _KEY:
        raise CodesNotConfigured()
    return hmac.new(
        _KEY.encode(), f"{email}|{purpose}|{code}".encode(), hashlib.sha256
    ).hexdigest()


def _now() -> datetime:
    # Naive UTC: pymongo round-trips datetimes as naive UTC.
    return datetime.utcnow()


def ensure_indexes(db) -> None:
    db[CODES_COLLECTION].create_index(
        "ttl_expiresAt", expireAfterSeconds=0
    )
    db[CODES_COLLECTION].create_index(
        [("email", 1), ("purpose", 1)], name="uniq_email_purpose", unique=True
    )


async def issue(db, email: str, purpose: str) -> str:
    """(Re)issue the live code for (email, purpose); returns the clear code."""
    from fastapi.concurrency import run_in_threadpool

    if not _KEY:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Email codes are not configured",
        )
    existing = await run_in_threadpool(
        db[CODES_COLLECTION].find_one, {"email": email, "purpose": purpose}
    )
    if existing and existing.get("sentAt") and _now() - existing["sentAt"] < timedelta(
        seconds=RESEND_SECONDS
    ):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Please wait a minute before asking for another code.",
        )
    code = f"{secrets.randbelow(10 ** 6):06d}"
    now = _now()
    doc = {
        "email": email,
        "purpose": purpose,
        "codeHash": _hash(email, purpose, code),
        "attempts": 0,
        "sentAt": now,
        "expiresAt": now + timedelta(minutes=TTL_MINUTES),
    }
    await run_in_threadpool(
        db[CODES_COLLECTION].replace_one,
        {"email": email, "purpose": purpose},
        doc,
        upsert=True,
    )
    return code


async def check(db, email: str, purpose: str, code: str) -> None:
    """Consume the code; raises 400 BAD_CODE on every failure shape."""
    from fastapi.concurrency import run_in_threadpool

    if not _KEY:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Email codes are not configured",
        )
    now = _now()
    doc = await run_in_threadpool(
        db[CODES_COLLECTION].find_one_and_update,
        {
            "email": email,
            "purpose": purpose,
            "attempts": {"$lt": MAX_ATTEMPTS},
            "expiresAt": {"$gt": now},
        },
        {"$inc": {"attempts": 1}},
    )
    ok = False
    if doc is not None:
        try:
            ok = hmac.compare_digest(doc.get("codeHash", ""), _hash(email, purpose, code.strip()))
        except CodesNotConfigured:
            ok = False
    if not ok:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=BAD_CODE
        )
    removed = await run_in_threadpool(
        db[CODES_COLLECTION].delete_one, {"_id": doc["_id"]}
    )
    if removed is None or removed.deleted_count == 0:
        # A parallel request consumed the same code first.
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=BAD_CODE
        )
