"""Reimbursement routes (doc 11).

Records live in the shared `cashFlow` collection with
`type: "Reimbursement"`. Every route takes the owner from the session
and verifies org ownership through `_verify_org_owner`. Receipt ids
are receipt keys (`googleDriveFileId` or the stringified `_id` for
local uploads), the same identity the receipts API uses.

The reimbursed state of a receipt is DERIVED from its record's
status — never stored on the receipt (see
`services/reimbursement.receipt_links`).
"""

import logging
from datetime import datetime

from bson import ObjectId
from bson.errors import InvalidId
from pymongo.errors import DuplicateKeyError
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.concurrency import run_in_threadpool

from app.models.reimbursement import (
    ReimbursementCreate,
    ReimbursementDelete,
    ReimbursementUpdate,
)
from app.routers.teams import (
    CASHFLOW_COLLECTION,
    COLLECTION_NAME,
    INVALID_ORG_ID,
    INVALID_TEAM_ID,
    NOT_AVAILABLE,
    RECEIPTS_COLLECTION,
    _parse_team_id,
    _verify_org_owner,
)
from app.services.reimbursement import receipt_key
from app.services.users import current_owner_id

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["reimbursements"])

RECORD_NOT_FOUND = "Reimbursement not found"
RECEIPT_NOT_LINKED = "Receipts can only be linked to an existing team"
TEAM_NOT_IN_ORG = "Team not found in this organization"
RECEIPTS_NOT_IN_TEAM = "Some selected receipts do not belong to this team"
OTHER_RECORD = "One of these receipts is already in another reimbursement record"
NO_FIELDS = "No fields to update"
EMPTY_NAME = "name cannot be empty"
CUSTOM_TEAM_REQUIRED = "teamInvolved is required for a custom team"
INVALID_RECORD_ID = "Invalid reimbursement id"


def _mongo(request: Request):
    mongo = request.app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=NOT_AVAILABLE
        )
    return mongo


def _parse_org_id(org_id: str) -> ObjectId:
    try:
        return ObjectId(org_id)
    except (InvalidId, TypeError):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_ORG_ID
        )


def _parse_record_id(record_id: str) -> ObjectId:
    try:
        return ObjectId(record_id)
    except (InvalidId, TypeError):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_RECORD_ID
        )


def _team_name(team: dict) -> str:
    return team.get("name") or team.get("team_name") or ""


def ensure_indexes(mongo) -> None:
    """One record per receipt: a partial unique multikey index."""
    if mongo is None or mongo.db is None:
        return
    mongo.db[CASHFLOW_COLLECTION].create_index(
        "receiptInvolved.receiptIds",
        unique=True,
        partialFilterExpression={"receiptInvolved.receiptIds": {"$exists": True}},
        name="uniq_receipt_link",
    )


def _oid_forms(ids: list[str]) -> list[ObjectId]:
    out: list[ObjectId] = []
    for rid in ids:
        try:
            out.append(ObjectId(rid))
        except (InvalidId, TypeError):
            pass
    return out


async def _resolve_team(mongo, org_oid: ObjectId, team_id: str):
    """Resolve teamInvolvedId to its team doc in the org, else 400."""
    team_oid = _parse_team_id(team_id)
    team = await mongo.read(COLLECTION_NAME, {"_id": team_oid})
    if team is None or str(team.get("orgId")) != str(org_oid):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=TEAM_NOT_IN_ORG
        )
    return team_oid, team


async def _existing_receipts(mongo, ids: list[str]) -> dict[str, dict]:
    """Map receipt key -> doc for every id that still exists."""
    if not ids:
        return {}
    docs = await mongo.read_many(
        RECEIPTS_COLLECTION,
        {
            "$or": [
                {"googleDriveFileId": {"$in": ids}},
                {"_id": {"$in": _oid_forms(ids)}},
            ]
        },
    )
    return {receipt_key(doc): doc for doc in docs}


def _receipt_name(doc: dict) -> str:
    return doc.get("receiptName") or doc.get("name") or ""


def _stored_pairs(doc: dict) -> dict[str, str]:
    involved = doc.get("receiptInvolved") or {}
    ids = involved.get("receiptIds") or []
    names = involved.get("receiptNames") or []
    return {rid: (names[i] if i < len(names) else "") for i, rid in enumerate(ids)}


async def _build_receipt_involved(mongo, team_oid, payload, keep, exclude_oid):
    """Validate ids and build the `receiptInvolved` doc (doc 11 §4).

    `keep` maps stored ids -> stored names: ids already on the record
    being edited, which may stay even if the receipt is gone. Only
    ids NOT in keep count as newly added (existence, duplicate, and
    link-conflict checks apply to those; the rest keep their names).
    """
    ids: list[str] = []
    for rid in (payload.receipt_ids if payload else []):
        if rid not in ids:
            ids.append(rid)
    if not ids:
        return {}

    existing = await _existing_receipts(mongo, ids)
    for rid in ids:
        if rid in keep:
            continue
        doc = existing.get(rid)
        if doc is None or doc.get("departmentID") != team_oid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=RECEIPTS_NOT_IN_TEAM
            )
    # Confirmed duplicates can't be reimbursed (newly added only).
    rejected = [
        _receipt_name(existing[rid])
        for rid in ids
        if rid not in keep
        and (existing.get(rid, {}).get("duplicateReview") or {}).get("status")
        == "confirmed"
    ]
    if rejected:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Confirmed duplicate receipts can't be reimbursed: %s"
            % ", ".join("'%s'" % r for r in rejected),
        )
    # Link conflict with another record (the unique index decides races).
    conflict_query = {
        "type": "Reimbursement",
        "receiptInvolved.receiptIds": {"$in": ids},
    }
    if exclude_oid is not None:
        conflict_query["_id"] = {"$ne": exclude_oid}
    conflicts = await mongo.read_many(CASHFLOW_COLLECTION, conflict_query)
    if conflicts:
        parts = []
        for conflict in conflicts:
            involved = conflict.get("receiptInvolved") or {}
            for rid in involved.get("receiptIds") or []:
                if rid in ids:
                    name = _stored_pairs(conflict).get(rid) or _receipt_name(
                        existing.get(rid, {})
                    )
                    parts.append(
                        "'%s' is already in reimbursement record '%s'"
                        % (name, conflict.get("name") or "")
                    )
                    break
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="; ".join(parts)
        )
    names = [
        keep[rid] if rid in keep else _receipt_name(existing.get(rid))
        for rid in ids
    ]
    return {"receiptIds": ids, "receiptNames": names}


async def _missing_receipts(mongo, ids: list[str]) -> list[str]:
    existing = await _existing_receipts(mongo, ids)
    return [rid for rid in ids if rid not in existing]


def _to_out(doc: dict, missing: list[str]) -> dict:
    involved = doc.get("receiptInvolved") or {}
    ids = involved.get("receiptIds") or []
    pairs = _stored_pairs(doc)
    # Legacy docs store names only (single receiptName or receiptNames
    # without ids): surfaced as receiptNames, never matched to receipts.
    legacy_names = involved.get("receiptNames") or (
        [involved["receiptName"]] if involved.get("receiptName") else []
    )
    missing_ids = [rid for rid in missing if rid in ids]
    missing_names = [pairs.get(rid) or rid for rid in missing_ids]
    return {
        "id": str(doc["_id"]),
        "name": doc.get("name") or "",
        "date": doc.get("datetime").strftime("%Y-%m-%d")
        if doc.get("datetime")
        else None,
        "teamInvolved": doc.get("teamInvolved") or "",
        "teamInvolvedId": str(doc["teamInvolvedId"])
        if doc.get("teamInvolvedId")
        else None,
        "amount": doc.get("amount") or 0.0,
        "status": doc.get("status") or "Not reimbursed",
        "receiptInvolved": {
            "receiptNames": [pairs[rid] for rid in ids] or legacy_names,
            "receiptIds": list(ids),
            "missingReceiptIds": missing_ids,
            "missingReceiptNames": missing_names,
        },
    }


def _totals(docs: list[dict]) -> dict:
    reimbursed = [d for d in docs if d.get("status") == "Reimbursed"]
    not_reimbursed = [d for d in docs if d.get("status") != "Reimbursed"]
    return {
        "reimbursed": round(sum(d.get("amount") or 0 for d in reimbursed), 2),
        "notReimbursed": round(sum(d.get("amount") or 0 for d in not_reimbursed), 2),
        "reimbursedCount": len(reimbursed),
        "notReimbursedCount": len(not_reimbursed),
    }


def _sort_key(doc: dict):
    return doc.get("datetime") or datetime.min


async def _records_for_org(mongo, org_oid: ObjectId) -> list[dict]:
    docs = await mongo.read_many(
        CASHFLOW_COLLECTION,
        {"orgId": {"$in": [org_oid, str(org_oid)]}, "type": "Reimbursement"},
    )
    return sorted(docs, key=_sort_key, reverse=True)


@router.get("/reimbursements")
async def list_reimbursements(
    request: Request,
    orgId: str = Query(..., min_length=1),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    org_oid = _parse_org_id(orgId)
    await _verify_org_owner(mongo, org_oid, owner_id)
    docs = await _records_for_org(mongo, org_oid)
    all_ids: list[str] = []
    for doc in docs:
        all_ids.extend((doc.get("receiptInvolved") or {}).get("receiptIds") or [])
    existing = await _existing_receipts(mongo, list(dict.fromkeys(all_ids)))
    records = []
    for doc in docs:
        involved_ids = (doc.get("receiptInvolved") or {}).get("receiptIds") or []
        missing = [rid for rid in involved_ids if rid not in existing]
        records.append(_to_out(doc, missing))
    return {"records": records, "totals": _totals(docs)}


@router.post("/reimbursements", status_code=status.HTTP_201_CREATED)
async def create_reimbursement(
    body: ReimbursementCreate,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    org_oid = _parse_org_id(body.org_id)
    await _verify_org_owner(mongo, org_oid, owner_id)

    name = (body.name or "").strip()
    if not name:
        raise HTTPException(status_code=422, detail=EMPTY_NAME)

    doc: dict = {
        "type": "Reimbursement",
        "name": name,
        "datetime": datetime(body.date.year, body.date.month, body.date.day),
        "amount": body.amount,
        "orgId": org_oid,
        "status": body.status,
        "receiptInvolved": {},
    }
    if body.team_involved_id:
        team_oid, team = await _resolve_team(mongo, org_oid, body.team_involved_id)
        doc["teamInvolvedId"] = team_oid
        doc["teamInvolved"] = _team_name(team)
        doc["receiptInvolved"] = await _build_receipt_involved(
            mongo, team_oid, body.receipt_involved, keep={}, exclude_oid=None
        )
    else:
        if body.receipt_involved and body.receipt_involved.receipt_ids:
            raise HTTPException(status_code=422, detail=RECEIPT_NOT_LINKED)
        custom = (body.team_involved or "").strip()
        if not custom:
            raise HTTPException(status_code=422, detail=CUSTOM_TEAM_REQUIRED)
        doc["teamInvolved"] = custom

    try:
        result = await mongo.create(CASHFLOW_COLLECTION, doc)
    except DuplicateKeyError:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=OTHER_RECORD)
    doc["_id"] = result.inserted_id
    return _to_out(doc, [])


@router.patch("/reimbursements/{record_id}")
async def update_reimbursement(
    record_id: str,
    body: ReimbursementUpdate,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    record_oid = _parse_record_id(record_id)
    record = await mongo.read(
        CASHFLOW_COLLECTION, {"_id": record_oid, "type": "Reimbursement"}
    )
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=RECORD_NOT_FOUND
        )
    stored_org = record.get("orgId")
    org_oid = (
        stored_org if isinstance(stored_org, ObjectId) else _parse_org_id(stored_org)
    )
    await _verify_org_owner(mongo, org_oid, owner_id)

    updates = body.model_dump(exclude_unset=True, by_alias=True)

    set_fields: dict = {}
    unset_fields: dict = {}
    old_team_id = record.get("teamInvolvedId")

    if "name" in updates:
        name = (updates["name"] or "").strip()
        if not name:
            raise HTTPException(status_code=422, detail=EMPTY_NAME)
        set_fields["name"] = name
    if "date" in updates:
        if updates["date"] is None:
            unset_fields["datetime"] = ""
        else:
            d = updates["date"]
            set_fields["datetime"] = datetime(d.year, d.month, d.day)
    if "amount" in updates:
        set_fields["amount"] = updates["amount"]
    if "status" in updates:
        set_fields["status"] = updates["status"]

    # --- team semantics (doc 11 §4 PATCH) ---
    new_team_id = old_team_id
    if "teamInvolvedId" in updates:
        if updates["teamInvolvedId"]:
            team_oid, team = await _resolve_team(
                mongo, org_oid, updates["teamInvolvedId"]
            )
            set_fields["teamInvolvedId"] = team_oid
            set_fields["teamInvolved"] = _team_name(team)
            new_team_id = team_oid
        else:
            # Key present but null/empty: switch to a custom team.
            custom = (updates.get("teamInvolved") or "").strip()
            if not custom:
                raise HTTPException(status_code=422, detail=CUSTOM_TEAM_REQUIRED)
            set_fields["teamInvolved"] = custom
            unset_fields["teamInvolvedId"] = ""
            new_team_id = None
    elif "teamInvolved" in updates and not old_team_id:
        # Rename a custom team; blank keeps the old name. A real
        # team's name always comes from its team doc.
        custom = (updates.get("teamInvolved") or "").strip()
        if custom:
            set_fields["teamInvolved"] = custom

    team_changed = new_team_id != old_team_id

    if "receiptInvolved" in updates:
        if new_team_id is None:
            if body.receipt_involved and body.receipt_involved.receipt_ids:
                raise HTTPException(status_code=422, detail=RECEIPT_NOT_LINKED)
            set_fields["receiptInvolved"] = {}
        else:
            keep = {} if team_changed else _stored_pairs(record)
            set_fields["receiptInvolved"] = await _build_receipt_involved(
                mongo, new_team_id, body.receipt_involved, keep=keep, exclude_oid=record_oid
            )
    elif team_changed:
        # The old team's receipts are invalid for the new team.
        set_fields["receiptInvolved"] = {}

    if not set_fields and not unset_fields:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=NO_FIELDS)

    write_doc = {"$set": set_fields}
    if unset_fields:
        write_doc["$unset"] = unset_fields
    try:
        await run_in_threadpool(
            mongo.db[CASHFLOW_COLLECTION].update_one,
            {"_id": record_oid},
            write_doc,
        )
    except DuplicateKeyError:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=OTHER_RECORD)

    updated = await mongo.read(
        CASHFLOW_COLLECTION, {"_id": record_oid, "type": "Reimbursement"}
    )
    involved_ids = (updated.get("receiptInvolved") or {}).get("receiptIds") or []
    missing = await _missing_receipts(mongo, involved_ids)
    return _to_out(updated, missing)


@router.post("/reimbursements/delete")
async def delete_reimbursements(
    body: ReimbursementDelete,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    org_oid = _parse_org_id(body.org_id)
    await _verify_org_owner(mongo, org_oid, owner_id)
    ids = _oid_forms(body.ids)
    if not ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_RECORD_ID
        )
    result = await mongo.delete(
        CASHFLOW_COLLECTION,
        {
            "_id": {"$in": ids},
            "orgId": {"$in": [org_oid, str(org_oid)]},
            "type": "Reimbursement",
        },
    )
    return {"deleted": result.deleted_count}
