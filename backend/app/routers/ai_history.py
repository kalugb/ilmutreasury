"""AI history read + bulk-run routes (doc 16 §4).

Prefix `/api/ai-history`. Identity comes from the session cookie;
client-sent `ownerId` params are ignored. Every route authorizes the
org owner and filters on orgId AND userId, so another user's entries
are never returned.
"""

import logging
import re
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.concurrency import run_in_threadpool

from app.models.ai_history import RunCreate, RunFinish
from app.services.ai import history as ai_history
from app.services.users import current_owner_id

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/ai-history", tags=["ai-history"])

NOT_AVAILABLE = "Database not available"
ORG_NOT_FOUND = "Organization not found"
RUN_NOT_FOUND = "Run not found"
HISTORY_NOT_FOUND = "History entry not found"
INVALID_HISTORY_ID = "Invalid history id"
TEAM_NOT_IN_ORG = "Team is not in this organization"

MAX_RUN_SCANS = ai_history.MAX_RUN_SCANS
STALE_RUN = ai_history.STALE_RUN

_KIND_RE = re.compile(r"^(all|scan|bulk_run)$")


def _mongo(request: Request):
    mongo = request.app.state.mongo
    if mongo is None or getattr(mongo, "client", None) is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=NOT_AVAILABLE
        )
    return mongo


def _history_db(request: Request):
    history_db = getattr(request.app.state, "history_mongo", None)
    if history_db is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=NOT_AVAILABLE
        )
    return history_db


def _col(request: Request):
    return _history_db(request)[ai_history.COLLECTION]


def _utc(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _team_names(mongo, team_ids: list[ObjectId]) -> dict:
    ids = [t for t in team_ids if t is not None]
    if not ids:
        return {}
    docs = mongo.db["departments"].find({"_id": {"$in": ids}}, {"name": 1})
    return {str(d["_id"]): (d.get("name") or "") for d in docs}


def _scan_out(doc: dict, team_names: dict) -> dict:
    team_id = doc.get("teamId")
    receipt = doc.get("receipt")
    out = {
        "id": str(doc["_id"]),
        "kind": "scan",
        "trigger": doc.get("trigger"),
        "runId": str(doc["runId"]) if doc.get("runId") else None,
        "teamId": str(team_id) if team_id else None,
        "teamName": team_names.get(str(team_id), "") if team_id else "",
        "receipt": receipt,
        "file": doc.get("file"),
        "input": doc.get("input"),
        "provider": doc.get("provider"),
        "status": doc.get("status"),
        "error": doc.get("error"),
        "result": doc.get("result"),
        "applied": doc.get("applied"),
        "startedAt": _utc(doc.get("startedAt")),
        "durationMs": doc.get("durationMs"),
    }
    return out


def _counts_blocking(col, run_ids: list[ObjectId], org_oid, user_oid_) -> dict:
    if not run_ids:
        return {}
    pipeline = [
        {
            "$match": {
                "kind": "scan",
                "runId": {"$in": run_ids},
                "orgId": org_oid,
                "userId": user_oid_,
            }
        },
        {
            "$group": {
                "_id": "$runId",
                "scanned": {"$sum": 1},
                "filled": {
                    "$sum": {
                        "$cond": [
                            {"$ne": [{"$ifNull": ["$applied", None]}, None]},
                            1,
                            0,
                        ]
                    }
                },
                "failed": {
                    "$sum": {
                        "$cond": [{"$eq": ["$status", "Failed"]}, 1, 0]
                    }
                },
            }
        },
    ]
    return {str(row["_id"]): row for row in col.aggregate(pipeline)}


def _run_out(doc: dict, team_names: dict, counts: dict) -> dict:
    team_id = doc.get("teamId")
    status_ = doc.get("status") or "In Progress"
    started_at = doc.get("startedAt")
    if status_ == "In Progress" and started_at is not None:
        started_utc = (
            started_at.replace(tzinfo=timezone.utc)
            if started_at.tzinfo is None
            else started_at
        )
        if datetime.now(timezone.utc) - started_utc > STALE_RUN:
            status_ = "Interrupted"
    row = counts.get(str(doc["_id"]), {})
    scanned = row.get("scanned", 0)
    filled = row.get("filled", 0)
    failed = row.get("failed", 0)
    return {
        "id": str(doc["_id"]),
        "kind": "bulk_run",
        "status": status_,
        "teamId": str(team_id) if team_id else None,
        "teamName": team_names.get(str(team_id), "") if team_id else "",
        "startedAt": _utc(started_at),
        "endedAt": _utc(doc.get("endedAt")),
        "lastError": doc.get("lastError"),
        "total": doc.get("total", 0),
        "scanned": scanned,
        "filled": filled,
        "failed": failed,
        "notSaved": scanned - filled - failed,
    }


def _list_query(kind: str) -> list[dict]:
    if kind == "scan":
        return [{"kind": "scan", "trigger": {"$ne": "bulk"}}]
    if kind == "bulk_run":
        return [{"kind": "bulk_run"}]
    return [{"kind": "bulk_run"}, {"kind": "scan", "trigger": {"$ne": "bulk"}}]


@router.post("/runs", status_code=status.HTTP_201_CREATED)
async def create_run(
    body: RunCreate,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    org_oid, user_oid_ = await ai_history.authorize(request, body.orgId, owner_id)
    team_oid = ai_history._parse_id(body.teamId)
    team = await mongo.read("departments", {"_id": team_oid})
    if team is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=TEAM_NOT_IN_ORG
        )
    team_org = team.get("orgId") or team.get("orgID")
    if str(team_org) != str(org_oid):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=TEAM_NOT_IN_ORG
        )
    doc = {
        "kind": "bulk_run",
        "userId": user_oid_,
        "orgId": org_oid,
        "teamId": team_oid,
        "status": "In Progress",
        "startedAt": datetime.now(timezone.utc),
        "endedAt": None,
        "total": body.total,
        "lastError": None,
    }
    try:
        result = await run_in_threadpool(_col(request).insert_one, doc)
    except Exception:
        logger.exception("AI history: could not create run")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=NOT_AVAILABLE
        )
    return {"runId": str(result.inserted_id)}


@router.post("/runs/{run_id}/finish")
async def finish_run(
    run_id: str,
    body: RunFinish,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    try:
        run_oid = ObjectId(run_id)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=RUN_NOT_FOUND
        )
    org_oid, user_oid_ = await ai_history.authorize(request, body.orgId, owner_id)
    result = await run_in_threadpool(
        _col(request).update_one,
        {
            "_id": run_oid,
            "kind": "bulk_run",
            "orgId": org_oid,
            "userId": user_oid_,
            "status": "In Progress",
        },
        {
            "$set": {
                "status": body.outcome,
                "endedAt": datetime.now(timezone.utc),
                "lastError": body.lastError,
            }
        },
    )
    if result.matched_count == 0:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=RUN_NOT_FOUND
        )
    return {"ok": True}


@router.get("")
async def list_history(
    request: Request,
    orgId: str = Query(min_length=1),
    kind: str = Query("all"),
    limit: int = Query(20, ge=1, le=50),
    offset: int = Query(0, ge=0),
    owner_id: str = Depends(current_owner_id),
):
    if not _KIND_RE.match(kind or ""):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invalid kind",
        )
    mongo = _mongo(request)
    org_oid, user_oid_ = await ai_history.authorize(request, orgId, owner_id)
    col = _col(request)
    query = {"$or": _list_query(kind), "orgId": org_oid, "userId": user_oid_}

    def _page() -> list[dict]:
        cursor = (
            col.find(query)
            .sort("startedAt", -1)
            .skip(offset)
            .limit(limit + 1)
        )
        return list(cursor)

    docs = await run_in_threadpool(_page)
    has_more = len(docs) > limit
    docs = docs[:limit]
    team_names = _team_names(mongo, [d.get("teamId") for d in docs])
    run_ids = [d["_id"] for d in docs if d.get("kind") == "bulk_run"]
    counts = await run_in_threadpool(
        _counts_blocking, col, run_ids, org_oid, user_oid_
    )
    items = []
    for doc in docs:
        if doc.get("kind") == "bulk_run":
            items.append(_run_out(doc, team_names, counts))
        else:
            items.append(_scan_out(doc, team_names))
    return {"items": items, "hasMore": has_more}


@router.get("/{item_id}")
async def get_history_item(
    item_id: str,
    request: Request,
    orgId: str = Query(min_length=1),
    owner_id: str = Depends(current_owner_id),
):
    try:
        item_oid = ObjectId(item_id)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_HISTORY_ID
        )
    mongo = _mongo(request)
    org_oid, user_oid_ = await ai_history.authorize(request, orgId, owner_id)
    col = _col(request)
    doc = await run_in_threadpool(
        col.find_one,
        {"_id": item_oid, "orgId": org_oid, "userId": user_oid_},
    )
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=HISTORY_NOT_FOUND
        )
    team_names = _team_names(mongo, [doc.get("teamId")])
    if doc.get("kind") == "bulk_run":
        def _scans() -> list[dict]:
            return list(
                col.find(
                    {
                        "kind": "scan",
                        "runId": doc["_id"],
                        "orgId": org_oid,
                        "userId": user_oid_,
                    }
                ).sort("startedAt", 1)
            )[:MAX_RUN_SCANS]

        scans = await run_in_threadpool(_scans)
        scan_names = _team_names(mongo, [s.get("teamId") for s in scans])
        counts = await run_in_threadpool(
            _counts_blocking, col, [doc["_id"]], org_oid, user_oid_
        )
        out = _run_out(doc, team_names, counts)
        out["scans"] = [_scan_out(s, scan_names) for s in scans]
        return out
    return _scan_out(doc, team_names)
