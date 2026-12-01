"""Shared collection constants and owner verification.

The teams feature (doc 04) lives here eventually; for doc 03 the
organization router reuses the constants and `_verify_org_owner`.
"""

from fastapi import APIRouter, HTTPException, status

from app.services.users import current_owner_id

router = APIRouter(prefix="/api", tags=["teams"])

COLLECTION_NAME = "departments"  # the real team collection
RECEIPTS_COLLECTION = "receipts"
CASHFLOW_COLLECTION = "cashFlow"
TYPE_CASH_IN = "Cash in"

SNAPSHOTS_COLLECTION = "snapshots"
AI_HISTORY_COLLECTION = "AIHistory"

ORGANIZATION_NOT_FOUND = "Organization not found"
NOT_AUTHORIZED = "Not authorized for this organization"


async def _verify_org_owner(mongo, org_oid, owner_id: str) -> dict:
    """Load the org document and confirm the caller owns it.

    Fail-closed: missing session owner, missing org and foreign org all
    stop the request before any read or write happens.
    """
    if not owner_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail=NOT_AUTHORIZED
        )
    org = await mongo.read("organizations", {"_id": org_oid})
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
