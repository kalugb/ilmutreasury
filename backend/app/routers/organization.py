"""Organization CRUD plus cascade delete, scoped to the session owner.

The owner identity always comes from the session cookie; any `ownerId`
sent by the client in a query string or body is ignored.
"""

import logging
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from app.models.organization import (
    CreateOrganizationRequest,
    UpdateOrganizationRequest,
)
from app.routers.teams import (
    CASHFLOW_COLLECTION,
    COLLECTION_NAME,
    RECEIPTS_COLLECTION,
    TYPE_CASH_IN,
    _verify_org_owner,
)
from app.services.supabase import supabase_ops
from app.services.users import current_owner_id

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["organizations"])

ORGANIZATIONS_COLLECTION = "organizations"
SNAPSHOTS_COLLECTION = "snapshots"
AI_HISTORY_COLLECTION = "AIHistory"

INVALID_ID = "Invalid organization id"
NOT_AVAILABLE = "Database not available"


def _to_out(doc: dict) -> dict:
    """Normalize a stored org document to the response shape."""
    return {
        "id": str(doc["_id"]),
        "orgName": doc.get("orgName") or doc.get("org_name") or "",
        "ownerId": doc.get("ownerId")
        or doc.get("owner_id")
        or doc.get("ownerID")
        or "",
        "createdAt": doc.get("createdAt") or doc.get("created_at"),
    }


def _parse_id(org_id: str) -> ObjectId:
    try:
        return ObjectId(org_id)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_ID
        )


def _mongo(request: Request):
    mongo = request.app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=NOT_AVAILABLE,
        )
    return mongo


@router.get("/organizations")
async def list_organizations(
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    docs = await mongo.read_many(
        ORGANIZATIONS_COLLECTION,
        {"ownerId": owner_id},
        sort=[("createdAt", 1)],
    )
    if not docs:
        # Legacy docs may store the owner under snake_case keys.
        docs = await mongo.read_many(
            ORGANIZATIONS_COLLECTION, {"owner_id": owner_id}
        )
    if not docs:
        docs = await mongo.read_many(
            ORGANIZATIONS_COLLECTION, {"ownerID": owner_id}
        )
    if not docs:
        # The frontend treats 404 on this route as "empty list".
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Organization not found",
        )
    return [_to_out(doc) for doc in docs]


@router.post("/organizations", status_code=status.HTTP_201_CREATED)
async def create_organization(
    payload: CreateOrganizationRequest,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    name = payload.org_name.strip()
    if not name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Organization name cannot be empty",
        )
    duplicate = await mongo.read(
        ORGANIZATIONS_COLLECTION,
        {"ownerId": owner_id, "orgName": name},
    )
    if duplicate is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Organization name already exists",
        )
    doc = {
        "orgName": name,
        "ownerId": owner_id,
        "createdAt": datetime.now(timezone.utc),
    }
    await mongo.create(ORGANIZATIONS_COLLECTION, doc)
    return _to_out(doc)


@router.put("/organizations/{org_id}")
async def update_organization(
    org_id: str,
    payload: UpdateOrganizationRequest,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    oid = _parse_id(org_id)
    name = payload.org_name.strip()
    if not name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Organization name cannot be empty",
        )
    org = await _verify_org_owner(mongo, oid, owner_id)
    duplicates = await mongo.read_many(
        ORGANIZATIONS_COLLECTION,
        {"ownerId": owner_id, "orgName": name},
    )
    if any(doc["_id"] != oid for doc in duplicates):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Organization name already exists",
        )
    await mongo.update_one(
        ORGANIZATIONS_COLLECTION,
        {"_id": oid},
        {"$set": {"orgName": name}},
    )
    # Keep the denormalized name on team documents in sync (the real
    # team collection is `departments`, both the ObjectId and string
    # org references are covered).
    await mongo.update(
        COLLECTION_NAME,
        {"orgId": {"$in": [oid, org_id]}},
        {"$set": {"orgName": name}},
    )
    org = await mongo.read(ORGANIZATIONS_COLLECTION, {"_id": oid})
    return _to_out(org if org is not None else {"_id": oid, "orgName": name})


async def _cascade_queries(mongo, oid: ObjectId) -> dict[str, dict]:
    """Delete queries per collection for the cascade."""
    id_str = str(oid)
    teams = await mongo.read_many(
        COLLECTION_NAME, {"orgId": {"$in": [oid, id_str]}}, ["_id"]
    )
    team_oids = [doc["_id"] for doc in teams]
    return {
        RECEIPTS_COLLECTION: {
            "$or": [
                {"departmentID": {"$in": team_oids}},
                {"orgID": {"$in": [oid, id_str]}},
            ]
        },
        CASHFLOW_COLLECTION: {
            "$or": [
                {"teamInvolvedId": {"$in": team_oids}},
                {"orgId": {"$in": [oid, id_str]}},
            ]
        },
        COLLECTION_NAME: {"orgId": {"$in": [oid, id_str]}},
        ORGANIZATIONS_COLLECTION: {"_id": oid},
    }


async def _cascade_scopes(mongo, oid: ObjectId) -> dict:
    """Everything the cascade will remove, read before deleting."""
    queries = await _cascade_queries(mongo, oid)
    receipts = await mongo.read_many(
        RECEIPTS_COLLECTION, queries[RECEIPTS_COLLECTION]
    )
    cash_flow = await mongo.read_many(
        CASHFLOW_COLLECTION, queries[CASHFLOW_COLLECTION]
    )
    return {"queries": queries, "receipts": receipts, "cashFlow": cash_flow}


@router.get("/organizations/{org_id}/delete-impact")
async def organization_delete_impact(
    org_id: str,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    oid = _parse_id(org_id)
    await _verify_org_owner(mongo, oid, owner_id)
    id_str = str(oid)
    queries = await _cascade_queries(mongo, oid)
    team_oids = [
        doc["_id"]
        for doc in await mongo.read_many(
            COLLECTION_NAME, queries[COLLECTION_NAME], ["_id"]
        )
    ]

    cash_flow = await mongo.read_many(
        CASHFLOW_COLLECTION, queries[CASHFLOW_COLLECTION]
    )
    records = [doc for doc in cash_flow if doc.get("type") != TYPE_CASH_IN]
    reimbursed = [doc for doc in records if doc.get("status") == "Reimbursed"]
    reimbursed_amount = round(
        sum(float(doc.get("amount") or 0) for doc in reimbursed), 2
    )

    snapshots = 0
    try:
        snapshots = await mongo.count_history(
            SNAPSHOTS_COLLECTION, {"orgId": oid}
        )
    except Exception:
        logger.exception("Could not count snapshots for delete impact")

    return {
        "teams": len(team_oids),
        "receipts": await mongo.count(
            RECEIPTS_COLLECTION, queries[RECEIPTS_COLLECTION]
        ),
        "records": len(records),
        "reimbursedRecords": len(reimbursed),
        "reimbursedAmount": reimbursed_amount,
        "cashIns": len(
            [doc for doc in cash_flow if doc.get("type") == TYPE_CASH_IN]
        ),
        "snapshots": snapshots,
    }


@router.delete("/organizations/{org_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_organization(
    org_id: str,
    request: Request,
    response: Response,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    oid = _parse_id(org_id)
    await _verify_org_owner(mongo, oid, owner_id)

    scope = await _cascade_scopes(mongo, oid)

    # Sequential delete_many, deliberately not wrapped in a transaction
    # (shortcut: a mid-run failure can leave partial deletes).
    for collection in (
        RECEIPTS_COLLECTION,
        CASHFLOW_COLLECTION,
        COLLECTION_NAME,
        ORGANIZATIONS_COLLECTION,
    ):
        await mongo.delete(collection, scope["queries"][collection])

    # Best-effort cleanup of history data. AIHistory docs may store the
    # org id as a string, so both forms are removed.
    id_forms = {"$in": [oid, str(oid)]}
    for cleanup in (
        lambda: mongo.delete_history(
            SNAPSHOTS_COLLECTION, {"orgId": id_forms}
        ),
        lambda: mongo.delete_history(
            AI_HISTORY_COLLECTION, {"orgId": id_forms}
        ),
    ):
        try:
            await cleanup()
        except Exception:
            logger.exception("History cleanup failed during org delete")

    await _cleanup_files(mongo, scope)


async def _cleanup_files(mongo, scope: dict) -> None:
    """Best-effort storage cleanup after the documents are gone."""
    for receipt in scope["receipts"]:
        path = receipt.get("storagePath")
        if not path:
            continue
        try:
            await supabase_ops.delete_receipt(path)
        except Exception:
            logger.exception("Receipt file cleanup failed for %s", path)
    for entry in scope["cashFlow"]:
        path = (entry.get("imageMetadata") or {}).get("storagePath")
        if not path:
            continue
        try:
            await supabase_ops.delete_cashin_image(path)
        except Exception:
            logger.exception(
                "Cash-in image cleanup failed for %s", path
            )
