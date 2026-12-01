"""Teams (collection `departments`) CRUD plus delete-impact/cascade.

The user-facing word is "team"; the MongoDB collection is
`departments` and receipts reference a team via `departmentID`.
Owner identity always comes from the session cookie; client-sent
`ownerId` is ignored. The organization router reuses the constants
and `_verify_org_owner` defined here.
"""

import logging
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.concurrency import run_in_threadpool
from pymongo.errors import OperationFailure, PyMongoError

from app.models.team import CreateTeamRequest, UpdateTeamRequest
from app.services.supabase import supabase_ops
from app.services.users import current_owner_id

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["teams"])

COLLECTION_NAME = "departments"  # the real team collection
ORG_COLLECTION = "organizations"
RECEIPTS_COLLECTION = "receipts"
CASHFLOW_COLLECTION = "cashFlow"
REIMBURSEMENT_COLLECTION = CASHFLOW_COLLECTION
TYPE_CASH_IN = "Cash in"
TYPE_REIMBURSEMENT = "Reimbursement"
CACHE_KEY_NAME = "departments"
RECEIPTS_CACHE_KEY_NAME = "receipts"
NO_TRANSACTIONS = 20

SNAPSHOTS_COLLECTION = "snapshots"
AI_HISTORY_COLLECTION = "AIHistory"

ORGANIZATION_NOT_FOUND = "Organization not found"
NOT_AUTHORIZED = "Not authorized for this organization"

NOT_AVAILABLE = "Database not available"
INVALID_ORG_ID = "Invalid orgId"
INVALID_TEAM_ID = "Invalid team id"


async def _verify_org_owner(mongo, org_oid, owner_id: str) -> dict:
    """Load the org document and confirm the caller owns it.

    Fail-closed: missing session owner, missing org and foreign org all
    stop the request before any read or write happens.
    """
    if not owner_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail=NOT_AUTHORIZED
        )
    org = await mongo.read(ORG_COLLECTION, {"_id": org_oid})
    if org is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ORGANIZATION_NOT_FOUND,
        )
    org_owner = (
        org.get("ownerId")
        or org.get("owner_id")
        or org.get("ownerID")
    )
    if org_owner != owner_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail=NOT_AUTHORIZED
        )
    return org


def _mongo(request: Request):
    mongo = request.app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=NOT_AVAILABLE,
        )
    return mongo


def _parse_org_id(org_id: str) -> ObjectId:
    try:
        return ObjectId(org_id)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_ORG_ID
        )


def _parse_team_id(team_id: str) -> ObjectId:
    try:
        return ObjectId(team_id)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_TEAM_ID
        )


def _to_out(doc: dict) -> dict:
    """Normalize a stored team document to the response shape."""
    return {
        "id": str(doc["_id"]),
        "name": doc.get("name") or doc.get("team_name") or "",
        "orgId": str(doc.get("orgId", "")),
        "orgName": doc.get("orgName") or "",
        "createdAt": doc.get("createdAt"),
        "budget": doc.get("budget") or 0,
        "used": doc.get("used") or 0,
        "members": doc.get("members") or [],
        "googleDriveFolderId": doc.get("googleDriveFolderId")
        or doc.get("google_drive_folder_id")
        or None,
    }


def _member_docs(members) -> list[dict]:
    return [{"name": m.name, "role": m.role} for m in (members or [])]


async def _team_for_delete(mongo, team_oid: ObjectId, org_id: str | None, owner_id: str) -> dict:
    team = await mongo.read(COLLECTION_NAME, {"_id": team_oid})
    if team is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Team not found"
        )
    if org_id:
        org_oid = _parse_org_id(org_id)
        if team.get("orgId") not in (org_oid, str(org_oid)):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Team does not belong to this organization",
            )
        await _verify_org_owner(mongo, org_oid, owner_id)
    else:
        # No orgId given: fall back to the team's own org so ownership
        # is still verified.
        team_org = team.get("orgId")
        if not isinstance(team_org, ObjectId):
            try:
                team_org = ObjectId(team_org)
            except Exception:
                team_org = None
        if team_org is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Team does not belong to this organization",
            )
        await _verify_org_owner(mongo, team_org, owner_id)
    return team


def _id_forms(team: dict, org_id: str | None) -> list:
    """Match the team id in both ObjectId and string forms (legacy docs)."""
    forms = [team["_id"], str(team["_id"])]
    return forms


@router.get("/teams")
async def list_teams(
    request: Request,
    org_id: str = Query("", alias="orgId"),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    if not org_id:
        return []
    org_oid = _parse_org_id(org_id)
    await _verify_org_owner(mongo, org_oid, owner_id)
    docs = await mongo.read_many(
        COLLECTION_NAME, {"orgId": org_oid}, sort=[("createdAt", -1)]
    )
    if not docs:
        # Legacy docs may store the org reference as a string.
        docs = await mongo.read_many(
            COLLECTION_NAME, {"orgId": org_id}, sort=[("createdAt", -1)]
        )
    return [_to_out(doc) for doc in docs]


@router.post("/teams", status_code=status.HTTP_201_CREATED)
async def create_team(
    payload: CreateTeamRequest,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    org_oid = _parse_org_id(payload.org_id)
    await _verify_org_owner(mongo, org_oid, owner_id)
    name = payload.team_name.strip()
    if not name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Team name cannot be empty",
        )
    duplicate = await mongo.read(
        COLLECTION_NAME,
        {"orgId": {"$in": [org_oid, payload.org_id]}, "name": name},
    )
    if duplicate is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Team name already exists",
        )
    org = await mongo.read(ORG_COLLECTION, {"_id": org_oid})
    if org is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ORGANIZATION_NOT_FOUND,
        )
    doc = {
        "name": name,
        "orgId": org_oid,
        "orgName": org.get("orgName") or org.get("org_name") or "",
        "createdAt": datetime.now(timezone.utc),
        "budget": float(payload.budget or 0),
        "used": 0,
        "members": _member_docs(payload.members),
        "googleDriveFolderId": payload.google_drive_folder_id or None,
    }
    await mongo.create(COLLECTION_NAME, doc)
    return _to_out(doc)


@router.put("/teams/{team_id}")
async def update_team(
    team_id: str,
    payload: UpdateTeamRequest,
    request: Request,
    org_id: str = Query("", alias="orgId"),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    team_oid = _parse_team_id(team_id)
    team = await _team_for_delete(mongo, team_oid, org_id, owner_id)

    updates: dict = {}
    if payload.team_name is not None:
        name = payload.team_name.strip()
        if not name:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Team name cannot be empty",
            )
        duplicates = await mongo.read_many(
            COLLECTION_NAME,
            {"orgId": {"$in": [team.get("orgId"), str(team.get("orgId"))]},
             "name": name},
        )
        if any(doc["_id"] != team_oid for doc in duplicates):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Team name already exists",
            )
        updates["name"] = name
    if payload.budget is not None:
        if payload.budget < 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Budget cannot be negative",
            )
        updates["budget"] = float(payload.budget)
    if payload.members is not None:
        updates["members"] = _member_docs(payload.members)
    if payload.google_drive_folder_id is not None:
        # Empty string clears the folder; None means "not sent".
        updates["googleDriveFolderId"] = payload.google_drive_folder_id
    if not updates:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No fields to update",
        )

    await mongo.update_one(
        COLLECTION_NAME, {"_id": team_oid}, {"$set": updates}
    )
    team = await mongo.read(COLLECTION_NAME, {"_id": team_oid})
    return _to_out(team if team is not None else {"_id": team_oid, **updates})


async def _team_impact(mongo, team: dict) -> dict:
    forms = _id_forms(team, None)
    query = {"departmentID": {"$in": forms}}
    records_query = {"teamInvolvedId": {"$in": forms}}
    cash_flow = await mongo.read_many(CASHFLOW_COLLECTION, records_query)
    records = [doc for doc in cash_flow if doc.get("type") != TYPE_CASH_IN]
    reimbursed = [doc for doc in records if doc.get("status") == "Reimbursed"]
    reimbursed_amount = round(
        sum(float(doc.get("amount") or 0) for doc in reimbursed), 2
    )
    return {
        "receipts": await mongo.count(RECEIPTS_COLLECTION, query),
        "records": len(records),
        "reimbursedRecords": len(reimbursed),
        "reimbursedAmount": reimbursed_amount,
    }


@router.get("/teams/{team_id}/delete-impact")
async def team_delete_impact(
    team_id: str,
    request: Request,
    org_id: str = Query("", alias="orgId"),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    team_oid = _parse_team_id(team_id)
    team = await _team_for_delete(mongo, team_oid, org_id, owner_id)
    return await _team_impact(mongo, team)


def _delete_team_data(client, db, team: dict) -> None:
    """Transactional delete: receipts + reimbursement records + team.

    Needs a replica set; on a standalone server the caller falls back to
    the compensating path below.
    """
    forms = _id_forms(team, None)
    with client.start_session() as session:

        def txn(s):
            db["receipts"].delete_many(
                {"departmentID": {"$in": forms}}, session=s
            )
            db["cashFlow"].delete_many(
                {"teamInvolvedId": {"$in": forms}}, session=s
            )
            db[COLLECTION_NAME].delete_one({"_id": team["_id"]}, session=s)

        # with_transaction starts, commits and retries the transaction
        # itself (aborting on failure); it needs a replica set.
        session.with_transaction(txn)


def _delete_team_data_compensating(client, db, team: dict) -> None:
    """Non-transactional delete with in-memory rollback.

    For standalone servers (no replica set). Snapshots every document
    set before deleting; on failure restores them via replace_one. Not
    crash-safe: a process kill mid-way can leave a partial delete.
    """
    forms = _id_forms(team, None)
    receipts = list(
        db["receipts"].find({"departmentID": {"$in": forms}})
    )
    records = list(
        db["cashFlow"].find({"teamInvolvedId": {"$in": forms}})
    )
    team_doc = db[COLLECTION_NAME].find_one({"_id": team["_id"]})
    try:
        db["receipts"].delete_many({"departmentID": {"$in": forms}})
        db["cashFlow"].delete_many({"teamInvolvedId": {"$in": forms}})
        db[COLLECTION_NAME].delete_one({"_id": team["_id"]})
    except Exception:
        for doc in receipts:
            db["receipts"].replace_one({"_id": doc["_id"]}, doc, upsert=True)
        for doc in records:
            db["cashFlow"].replace_one({"_id": doc["_id"]}, doc, upsert=True)
        if team_doc is not None:
            db[COLLECTION_NAME].replace_one(
                {"_id": team_doc["_id"]}, team_doc, upsert=True
            )
        raise


def _sync_delete_team_data(client, db, team: dict) -> None:
    try:
        _delete_team_data(client, db, team)
    except OperationFailure as exc:
        if exc.code != NO_TRANSACTIONS:
            raise
        _delete_team_data_compensating(client, db, team)


@router.delete("/teams/{team_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_team(
    team_id: str,
    request: Request,
    org_id: str = Query("", alias="orgId"),
    confirm_records: bool = Query(False, alias="confirmRecords"),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    team_oid = _parse_team_id(team_id)
    team = await _team_for_delete(mongo, team_oid, org_id, owner_id)
    impact = await _team_impact(mongo, team)
    if impact["records"] > 0 and not confirm_records:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "This team has %d reimbursement record(s) that would be "
                "deleted forever. Confirm to delete them."
                % impact["records"]
            ),
        )

    # Read the receipts before deleting so files can be cleaned up.
    forms = _id_forms(team, None)
    receipts = await mongo.read_many(
        RECEIPTS_COLLECTION, {"departmentID": {"$in": forms}}
    )

    try:
        await run_in_threadpool(
            _sync_delete_team_data, mongo.client, mongo.db, team
        )
    except PyMongoError:
        logger.exception("Team delete failed for %s", team_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not delete the team. Nothing was deleted.",
        )

    # Best-effort storage cleanup. Drive files are never touched.
    for receipt in receipts:
        path = receipt.get("storagePath")
        if not path:
            continue
        try:
            await supabase_ops.delete_receipt(path)
        except Exception:
            logger.exception("Receipt file cleanup failed for %s", path)
