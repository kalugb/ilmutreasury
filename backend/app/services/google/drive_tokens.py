"""Per-user Drive token storage and service resolution.

Tokens live encrypted on the user document (`googleDrive.tokenEnc`);
the plaintext never leaves this module and is never logged. The
in-memory service cache is per process.
"""

import json
import threading
from datetime import datetime, timezone

import requests
from fastapi import HTTPException, status
from google.auth.exceptions import RefreshError
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build

from app.config import TOKEN_ENCRYPTION_KEY
from app.services import crypto
from app.services.google.google_connect import SCOPES
from app.services.google.google_ops import GoogleDriveService

USER_COLLECTION = "user"

DRIVE_NOT_CONNECTED = (
    "The organization owner hasn't connected Google Drive. "
    "Connect it in Settings."
)
DRIVE_EXPIRED = (
    "Google Drive access expired or was revoked. The organization "
    "owner needs to reconnect Google Drive in Settings."
)
DRIVE_UNCONFIGURED = (
    "Google Drive is not configured on the server "
    "(TOKEN_ENCRYPTION_KEY is missing)."
)


class DriveNotConnected(Exception):
    pass


# Per-process service cache; with several workers a disconnect only
# clears its own worker's entry.
_services: dict[str, GoogleDriveService] = {}
_lock = threading.Lock()


def _forget(user_key: str) -> None:
    with _lock:
        _services.pop(user_key, None)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def save_connection(db, user_key: str, creds_json: str, email: str | None, extra: dict | None = None) -> None:
    """Store the encrypted credentials on the user document (blocking)."""
    doc = {
        "connected": True,
        "accountEmail": email,
        "scopes": SCOPES,
        "connectedAt": _now(),
        "tokenEnc": crypto.encrypt(creds_json),
    }
    update: dict = {
        "$set": {
            "googleDrive": doc,
            "updatedAt": _now(),
        }
    }
    if extra:
        update["$set"].update(extra)
    db[USER_COLLECTION].update_one({"userKey": user_key}, update, upsert=True)
    _forget(user_key)


def mark_disconnected(db, user_key: str) -> None:
    """Keep accountEmail (so the UI can say who to reconnect) but drop
    the token: Google already rejected it."""
    db[USER_COLLECTION].update_one(
        {"userKey": user_key},
        {
            "$set": {"googleDrive.connected": False, "updatedAt": _now()},
            "$unset": {"googleDrive.tokenEnc": ""},
        },
    )
    _forget(user_key)


def disconnect(db, user_key: str) -> None:
    """Revoke the token at Google (best effort) and clear the connection."""
    doc = db[USER_COLLECTION].find_one({"userKey": user_key}) or {}
    drive = doc.get("googleDrive") or {}
    token_enc = drive.get("tokenEnc")
    if token_enc and crypto.encryption_ready():
        try:
            creds = json.loads(crypto.decrypt(token_enc))
            token = creds.get("refresh_token") or creds.get("token")
            if token:
                requests.post(
                    "https://oauth2.googleapis.com/revoke",
                    params={"token": token},
                    timeout=5,
                )
        except Exception as exc:
            # Never log token data or Google's error text.
            print(f"Drive revoke failed: {type(exc).__name__}")
    db[USER_COLLECTION].update_one(
        {"userKey": user_key},
        {"$set": {"googleDrive": None, "updatedAt": _now()}},
    )
    _forget(user_key)


def service_for_user(db, user_key: str) -> GoogleDriveService:
    """The user's Drive service (blocking), refreshed when needed.

    Raises DriveNotConnected, crypto.InvalidToken (key changed) or
    RefreshError (token revoked/expired).
    """
    with _lock:
        cached = _services.get(user_key)
    if cached is not None:
        return cached
    doc = db[USER_COLLECTION].find_one({"userKey": user_key}) or {}
    drive = doc.get("googleDrive") or {}
    if not drive.get("connected") or not drive.get("tokenEnc"):
        raise DriveNotConnected()
    creds = Credentials.from_authorized_user_info(
        json.loads(crypto.decrypt(drive["tokenEnc"])), SCOPES
    )
    if not creds.valid:
        creds.refresh(_google_request())
    service = GoogleDriveService(
        build("drive", "v3", credentials=creds, cache_discovery=False)
    )
    with _lock:
        _services[user_key] = service
    return service


def _google_request():
    from google.auth.transport.requests import Request

    return Request()


def org_owner_key(db, org_id: str) -> str:
    """The organization owner's userKey as a string (blocking).

    Raises DriveNotConnected for a bad id or missing owner; the caller
    maps it to the same 409 (the owner without a connection and a bad
    org are indistinguishable to the client).
    """
    from bson import ObjectId
    from bson.errors import InvalidId

    try:
        oid = ObjectId(org_id)
    except (InvalidId, TypeError):
        raise DriveNotConnected()
    org = db["organizations"].find_one({"_id": oid}) or {}
    owner = org.get("ownerId") or org.get("owner_id") or org.get("ownerID")
    if not owner:
        raise DriveNotConnected()
    return str(owner)


async def run_for_org(request, org_id: str, fn, *args):
    """Run `fn(owner_service, *args)` with the org owner's Drive service.

    Blocking work runs in the threadpool. Errors are mapped to the
    doc's HTTP responses; Drive HttpErrors pass through to the caller.
    """
    from fastapi.concurrency import run_in_threadpool

    mongo = request.app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database not available",
        )
    db = mongo.db
    try:
        owner_key = await run_in_threadpool(org_owner_key, db, org_id)
        return await run_in_threadpool(_run_with_service, db, owner_key, fn, *args)
    except DriveNotConnected:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=DRIVE_NOT_CONNECTED
        )
    except (RefreshError, crypto.InvalidToken):
        await run_in_threadpool(mark_disconnected, db, owner_key_safe(db, org_id))
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=DRIVE_EXPIRED
        )
    except RuntimeError as exc:
        if "TOKEN_ENCRYPTION_KEY" in str(exc):
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=DRIVE_UNCONFIGURED,
            )
        raise


def _run_with_service(db, owner_key: str, fn, *args):
    return fn(service_for_user(db, owner_key), *args)


def owner_key_safe(db, org_id: str) -> str | None:
    try:
        return org_owner_key(db, org_id)
    except Exception:
        return None


def connected_count(db) -> int:
    return db[USER_COLLECTION].count_documents({"googleDrive.connected": True})


def drive_status(doc: dict) -> dict:
    """API status shape; the token itself is never returned."""
    drive = doc.get("googleDrive") or {}
    connected = bool(drive.get("connected") and drive.get("tokenEnc"))
    return {
        "connected": connected,
        "accountEmail": drive.get("accountEmail"),
        "connectedAt": drive.get("connectedAt"),
    }
