"""AI history logging for receipt scans (doc 06 §3.7).

Each scan run is recorded in the `AIHistory` collection on the
history DB, and a later manual PATCH can mark the run as applied so
the audit trail shows which values a person accepted.
"""

import logging
from datetime import datetime, timezone

from bson import ObjectId

from app.routers.teams import AI_HISTORY_COLLECTION

logger = logging.getLogger(__name__)


async def run_logged(
    mongo, fn, *, owner_id: str, org_id, team_id, trigger: str, action: str
):
    """Run `fn()` and record its outcome; the log never blocks the result.

    Returns `(result, history_id)`. When the history write fails the
    scan still succeeds with history_id None.
    """
    result = await fn() if _is_async(fn) else await _run_sync(fn)
    doc = {
        "ownerId": owner_id,
        "orgId": str(org_id),
        "teamId": str(team_id),
        "trigger": trigger,
        "action": action,
        "createdAt": datetime.now(timezone.utc),
        "applied": False,
        "result": result,
    }
    try:
        await mongo._run(
            mongo.history_collection(AI_HISTORY_COLLECTION).insert_one, doc
        )
    except Exception:
        logger.exception("AI history write failed")
        return result, None
    return result, str(doc["_id"])


async def mark_applied(mongo, history_id: str) -> None:
    if not history_id:
        return
    try:
        await mongo._run(
            mongo.history_collection(AI_HISTORY_COLLECTION).update_one,
            {"_id": ObjectId(history_id)},
            {"$set": {"applied": True, "appliedAt": datetime.now(timezone.utc)}},
        )
    except Exception:
        logger.exception("AI history mark_applied failed")


def _is_async(fn) -> bool:
    import inspect

    return inspect.iscoroutinefunction(fn)


async def _run_sync(fn):
    from fastapi.concurrency import run_in_threadpool

    return await run_in_threadpool(fn)
