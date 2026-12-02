"""AI history audit trail (doc 16).

The `AIHistory` collection on the history DB holds two document kinds
told apart by `kind`: `kind: "scan"` (one AI receipt scan) and
`kind: "bulk_run"` (one "Fill all with AI" run). Entries live for 14
days (TTL on `startedAt`); logging is best effort and never fails a
scan.
"""

import logging
from datetime import datetime, timedelta, timezone

from bson import ObjectId
from fastapi import HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool

logger = logging.getLogger(__name__)

COLLECTION = "AIHistory"
RETENTION_SECONDS = 14 * 24 * 3600
STALE_RUN = timedelta(minutes=30)
TRIGGERS = ("upload_form", "receipt_edit", "bulk")
MAX_RUN_SCANS = 1000


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def user_oid(owner_key: str | None) -> ObjectId:
    """Map a session owner key to a stable 12-byte ObjectId.

    A valid 24-hex key maps through directly; anything else derives a
    deterministic id (md5 of the key) so distinct keys stay distinct.
    """
    key = owner_key or ""
    if len(key) == 24:
        try:
            return ObjectId(key)
        except Exception:
            pass
    import hashlib

    digest = hashlib.md5(key.encode("utf-8")).hexdigest()
    return ObjectId(digest[:24])


def _history_db(request: Request):
    mongo = request.app.state.mongo
    history_db = getattr(request.app.state, "history_mongo", None)
    if mongo is None or getattr(mongo, "client", None) is None or history_db is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database not available",
        )
    return history_db


def _parse_id(value: str) -> ObjectId:
    from app.routers.teams import INVALID_ORG_ID

    try:
        return ObjectId(value)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_ORG_ID
        )


async def authorize(request: Request, org_id: str, owner_id: str):
    """Fail-closed ownership gate; returns (org_oid, user_oid).

    A 403 from _verify_org_owner becomes 404 so a non-owner cannot
    tell that the organization exists.
    """
    from app.routers.teams import _verify_org_owner

    mongo = request.app.state.mongo
    org_oid = _parse_id(org_id)
    try:
        await _verify_org_owner(mongo, org_oid, owner_id)
    except HTTPException as exc:
        if exc.status_code == status.HTTP_403_FORBIDDEN:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Organization not found",
            )
        raise
    return org_oid, user_oid(owner_id)


def _insert_scan_blocking(history_db, doc: dict) -> str | None:
    try:
        result = history_db[COLLECTION].insert_one(doc)
        return str(result.inserted_id)
    except Exception:
        logger.exception("AI history: could not log scan (%s)", doc.get("trigger"))
        return None


async def run_logged(
    request: Request,
    ctx: dict,
    file: dict | None,
    receipt: dict | None,
    do_scan,
):
    """Run `do_scan(meta)` and record the outcome as a `kind: "scan"` doc.

    `ctx = {owner_id, org_id, team_id, trigger, run_id}`; `meta` collects
    `input` and `provider`, set by the scan itself. Returns
    `(result, history_id)`; failures are logged as Failed and re-raised.
    """
    history_db = _history_db(request)
    owner_id = ctx.get("owner_id") or ""
    org_id = ctx.get("org_id")
    trigger = ctx.get("trigger")
    meta: dict = {}
    started = _utcnow()
    t0 = datetime.now().timestamp()
    try:
        result = await do_scan(meta)
        outcome = {"status": "Succeeded", "result": result, **meta}
    except Exception as exc:
        outcome = {"status": "Failed", "error": _message(exc), **meta}
        await _insert_scan(request, history_db, ctx, file, receipt, outcome, started, t0)
        raise
    history_id = await _insert_scan(
        request, history_db, ctx, file, receipt, outcome, started, t0
    )
    return result, history_id


def _message(exc: Exception) -> str:
    detail = getattr(exc, "detail", None)
    text = str(detail if detail else exc)
    return text[:300]


async def _insert_scan(
    request: Request,
    history_db,
    ctx: dict,
    file: dict | None,
    receipt: dict | None,
    outcome: dict,
    started: datetime,
    t0: float,
) -> str | None:
    """Best effort: never raises, returns the history id or None."""
    try:
        owner_id = ctx.get("owner_id") or ""
        org_id = ctx.get("org_id")
        trigger = ctx.get("trigger")
        if not owner_id or org_id is None or trigger not in TRIGGERS:
            return None
        org_oid, user_oid_ = await authorize(request, str(org_id), owner_id)
        run_oid = None
        run_id = ctx.get("run_id")
        if trigger == "bulk" and run_id:
            try:
                run_doc = await run_in_threadpool(
                    history_db[COLLECTION].find_one,
                    {
                        "_id": ObjectId(str(run_id)),
                        "kind": "bulk_run",
                        "orgId": org_oid,
                        "userId": user_oid_,
                    },
                )
                if run_doc is not None:
                    run_oid = run_doc["_id"]
            except Exception:
                run_oid = None
        team_id = ctx.get("team_id")
        try:
            team_oid = ObjectId(str(team_id)) if team_id else None
        except Exception:
            team_oid = None
        duration_ms = int((datetime.now().timestamp() - t0) * 1000)
        doc = {
            "kind": "scan",
            "userId": user_oid_,
            "orgId": org_oid,
            "teamId": team_oid,
            "trigger": trigger,
            "runId": run_oid,
            "receipt": receipt,
            "file": file,
            "input": outcome.get("input"),
            "provider": outcome.get("provider"),
            "status": outcome["status"],
            "error": outcome.get("error"),
            "result": outcome.get("result"),
            "applied": None,
            "startedAt": started,
            "durationMs": duration_ms,
        }
        return await run_in_threadpool(
            _insert_scan_blocking, history_db, doc
        )
    except Exception:
        logger.exception("AI history: could not log scan")
        return None


async def mark_applied(
    request: Request,
    history_id: str,
    owner_id: str,
    org_oid: ObjectId,
    receipt_id: str,
    applied: dict,
) -> None:
    """Record what the run actually saved, right after the PATCH succeeded."""
    if not history_id or not receipt_id:
        return
    try:
        history_db = _history_db(request)
        await run_in_threadpool(
            history_db[COLLECTION].update_one,
            {
                "_id": ObjectId(history_id),
                "kind": "scan",
                "orgId": org_oid,
                "userId": user_oid(owner_id),
                "receipt.receiptId": receipt_id,
            },
            {"$set": {"applied": applied}},
        )
    except Exception:
        logger.exception("AI history: could not mark applied")


def ensure_indexes(history_db) -> None:
    col = history_db[COLLECTION]
    col.create_index(
        "startedAt", expireAfterSeconds=RETENTION_SECONDS, name="ttl_startedAt"
    )
    col.create_index(
        [("orgId", 1), ("userId", 1), ("startedAt", -1)], name="org_user_time"
    )
    col.create_index("runId", name="run", sparse=True)
