"""User-scoped routes: Google Drive connection management (doc 09)."""

import logging

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool

from app.services.google import drive_tokens
from app.services.google import google_connect
from app.services.users import get_current_user, SESSION_COOKIE

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/users", tags=["users"])


def _mongo(request: Request):
    mongo = request.app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database not available",
        )
    return mongo


@router.get("/me/google-drive")
async def drive_status_route(user: dict = Depends(get_current_user), request: Request = None):
    mongo = _mongo(request)
    doc = await run_in_threadpool(
        mongo.db[drive_tokens.USER_COLLECTION].find_one, {"userKey": user["userKey"]}
    )
    return drive_tokens.drive_status(doc or {})


@router.post("/me/google-drive/connect")
async def drive_connect_route(request: Request, user: dict = Depends(get_current_user)):
    try:
        auth_url, _ = google_connect.authorization_url(user["userKey"])
        return {"authUrl": auth_url}
    except RuntimeError:
        logger.exception("Google Drive connect is not configured")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google Drive connect is not configured on the server.",
        )


@router.delete("/me/google-drive")
async def drive_disconnect_route(request: Request, user: dict = Depends(get_current_user)):
    mongo = _mongo(request)
    await run_in_threadpool(
        drive_tokens.disconnect, mongo.db, user["userKey"]
    )
    return {"connected": False, "accountEmail": None, "connectedAt": None}
