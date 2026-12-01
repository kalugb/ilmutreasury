"""Unauthenticated Google OAuth callback (doc 09).

The user comes from the encrypted, time-limited `state` — never from a
query param — so it cannot be swapped. Every failure redirects to the
frontend with ?googleDrive=error; only the exception type is logged,
never Google's error text or token data.
"""

import logging

from fastapi import APIRouter
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from app.config import FRONTEND_URL
from app.services.google import drive_tokens, google_connect

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/connect", tags=["google-connect"])


def _redirect(ok: bool) -> RedirectResponse:
    return RedirectResponse(
        f"{FRONTEND_URL}/?googleDrive={'connected' if ok else 'error'}",
        status_code=302,
    )


@router.get("/google/callback")
async def google_callback(code: str = "", state: str = "", error: str = ""):
    if error or not code or not state:
        return _redirect(False)
    from app.main import mongo_service

    if mongo_service.client is None:
        return _redirect(False)
    try:
        user_key, creds_json, email = await run_in_threadpool(
            google_connect.finish_authorization, code, state
        )
        await run_in_threadpool(
            drive_tokens.save_connection,
            mongo_service.db,
            user_key,
            creds_json,
            email,
        )
    except Exception as exc:
        logger.exception("Google connect failed: %s", type(exc).__name__)
        return _redirect(False)
    return _redirect(True)
