"""Cash in and cash flow summary routes (doc 10).

Cash in records live in the shared `cashFlow` collection with
`type: "Cash in"`. Every route takes the owner from the session and
verifies org ownership through `_verify_org_owner`. Proof images are
stored in the private Supabase bucket `cashInImage`; `storagePath`
never leaves the server (the image is served only through the
owner-checked `/api/cashins/{id}/image` route).

The balance rule (doc 10 §4): `balance = total cash in - total
reimbursement`, counting EVERY reimbursement record whatever its
status.
"""

import logging
import re
import uuid
from datetime import date, datetime, time, timezone

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response

from app.models.cashin import CashInDelete
from app.routers.teams import (
    CASHFLOW_COLLECTION,
    INVALID_ORG_ID,
    NOT_AVAILABLE,
    TYPE_CASH_IN,
    TYPE_REIMBURSEMENT,
    _verify_org_owner,
)
from app.services.supabase import supabase_ops
from app.services.users import current_owner_id

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["cash in"])

RECORD_NOT_FOUND = "Cash in record not found"
NO_IMAGE = "This record has no proof image"
NO_FIELDS = "No fields to update"
EMPTY_FIELDS = "name and source cannot be empty"
BAD_IMAGE_TYPE = "Proof must be a PNG, JPEG, WebP or GIF image"
IMAGE_TOO_LARGE = "Proof image is larger than 10 MB"
IMAGE_EMPTY = "Proof image is empty"
STORE_FAILED = "Could not store the proof image"
LOAD_FAILED = "Could not load the proof image"
INVALID_RECORD_ID = "Invalid cash in id"

HISTORY_MAX = 100
MAX_IMAGE_BYTES = 10 * 1024 * 1024
ALLOWED_IMAGE_TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif"}
_EXT_RE = re.compile(r"^\.[a-z0-9]{1,8}$")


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


def _utc(value: datetime | None) -> datetime | None:
    """Treat naive Mongo datetimes as UTC; normalize aware ones to it."""
    if value is None:
        return None
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _as_datetime(value: date) -> datetime:
    return datetime.combine(value, time.min, tzinfo=timezone.utc).replace(
        tzinfo=None
    )


def _ext(file_name: str) -> str:
    lowered = (file_name or "").lower()
    dot = lowered.rfind(".")
    if dot < 0:
        return ""
    candidate = lowered[dot:]
    return candidate if _EXT_RE.match(candidate) else ""


def _storage_path(org_oid: ObjectId, record_oid: ObjectId, file_name: str) -> str:
    return "%s/%s-%s%s" % (org_oid, record_oid, uuid.uuid4().hex[:8], _ext(file_name))


async def _read_image(file: UploadFile | None):
    """Validate an upload part; returns (data, mime, file_name) or None."""
    if file is None or not (file.filename or "").strip():
        return None
    content_type = (file.content_type or "").lower()
    if content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=BAD_IMAGE_TYPE,
        )
    data = await file.read(MAX_IMAGE_BYTES + 1)
    if len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=IMAGE_TOO_LARGE,
        )
    if not data:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=IMAGE_EMPTY
        )
    return data, content_type, file.filename


def _to_out(doc: dict) -> dict:
    meta = doc.get("imageMetadata") or {}
    safe_meta = {
        "fileName": meta.get("fileName"),
        "mimeType": meta.get("mimeType"),
        "size": meta.get("size"),
    }
    when = _utc(doc.get("datetime"))
    return {
        "id": str(doc["_id"]),
        "name": doc.get("name") or "",
        "date": when.strftime("%Y-%m-%d") if when else None,
        "amount": doc.get("amount") or 0.0,
        "source": doc.get("source") or "",
        "type": TYPE_CASH_IN,
        "hasImage": bool(meta.get("storagePath")),
        "imageMetadata": safe_meta if meta else {},
    }


async def image_response(meta: dict) -> Response:
    """Serve a stored proof image (shared with the snapshot route, doc 12)."""
    try:
        data = await supabase_ops.download_cashin_image(meta["storagePath"])
    except Exception:
        logger.exception("Proof image download failed for %s", meta.get("storagePath"))
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=LOAD_FAILED
        )
    media_type = meta.get("mimeType")
    if media_type not in ALLOWED_IMAGE_TYPES:
        media_type = "application/octet-stream"
    return Response(
        content=bytes(data),
        media_type=media_type,
        headers={
            "Cache-Control": "private, max-age=3600",
            "X-Content-Type-Options": "nosniff",
        },
    )


def _sort_key(doc: dict):
    when = _utc(doc.get("datetime")) or datetime.min
    return (when, str(doc["_id"]))


def build_cashflow(cashins: list[dict], reimbursements: list[dict], limit: int, offset: int) -> dict:
    """Merge both kinds into one history (doc 10 §4 /api/cashflow)."""
    total_in = sum(d.get("amount") or 0 for d in cashins)
    total_out = sum(d.get("amount") or 0 for d in reimbursements)
    history = []
    for doc in cashins:
        when = _utc(doc.get("datetime"))
        history.append(
            {
                "kind": TYPE_CASH_IN,
                "id": str(doc["_id"]),
                "name": doc.get("name") or "",
                "amount": doc.get("amount") or 0.0,
                "detail": doc.get("source") or "",
                "date": when.strftime("%Y-%m-%d") if when else None,
                "_key": _sort_key(doc),
            }
        )
    for doc in reimbursements:
        when = _utc(doc.get("datetime"))
        history.append(
            {
                "kind": TYPE_REIMBURSEMENT,
                "id": str(doc["_id"]),
                "name": doc.get("name") or "",
                "amount": doc.get("amount") or 0.0,
                "detail": doc.get("teamInvolved") or "",
                "date": when.strftime("%Y-%m-%d") if when else None,
                "_key": _sort_key(doc),
            }
        )
    history.sort(key=lambda e: e["_key"], reverse=True)
    for entry in history:
        del entry["_key"]
    total = len(history)
    return {
        "balance": round(total_in - total_out, 2),
        "totalCashIn": round(total_in, 2),
        "totalReimbursement": round(total_out, 2),
        "cashInCount": len(cashins),
        "reimbursementCount": len(reimbursements),
        "history": history[offset : offset + limit],
        "total": total,
        "hasMore": offset + limit < total,
    }


def _org_filter(org_oid: ObjectId) -> dict:
    return {"orgId": {"$in": [org_oid, str(org_oid)]}}


async def _drop_file(storage_path: str | None) -> None:
    if not storage_path:
        return
    try:
        await supabase_ops.delete_cashin_image(storage_path)
    except Exception:
        logger.exception("Could not remove proof file %s", storage_path)


@router.get("/cashins")
async def list_cash_in(
    request: Request,
    orgId: str = Query(..., min_length=1),
    ownerId: str | None = Query(None),  # cosmetic; identity comes from the cookie
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    org_oid = _parse_org_id(orgId)
    await _verify_org_owner(mongo, org_oid, owner_id)
    docs = await mongo.read_many(
        CASHFLOW_COLLECTION, {**_org_filter(org_oid), "type": TYPE_CASH_IN}
    )
    docs = sorted(docs, key=_sort_key, reverse=True)
    records = [_to_out(doc) for doc in docs]
    return {
        "records": records,
        "total": round(sum(r["amount"] for r in records), 2),
        "count": len(records),
    }


@router.get("/cashflow")
async def get_cashflow(
    request: Request,
    orgId: str = Query(..., min_length=1),
    limit: int = Query(5, ge=1, le=HISTORY_MAX),
    offset: int = Query(0, ge=0),
    ownerId: str | None = Query(None),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    org_oid = _parse_org_id(orgId)
    await _verify_org_owner(mongo, org_oid, owner_id)
    docs = await mongo.read_many(
        CASHFLOW_COLLECTION,
        {**_org_filter(org_oid), "type": {"$in": [TYPE_CASH_IN, TYPE_REIMBURSEMENT]}},
    )
    cashins = [d for d in docs if d.get("type") == TYPE_CASH_IN]
    reimbursements = [d for d in docs if d.get("type") == TYPE_REIMBURSEMENT]
    return build_cashflow(cashins, reimbursements, limit, offset)


@router.post("/cashins", status_code=status.HTTP_201_CREATED)
async def create_cash_in(
    request: Request,
    orgId: str = Form(...),
    name: str = Form(..., max_length=200),
    date: date = Form(...),
    amount: float = Form(..., ge=0, le=1e12),
    source: str = Form(..., max_length=200),
    file: UploadFile | None = File(None),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    org_oid = _parse_org_id(orgId)
    await _verify_org_owner(mongo, org_oid, owner_id)

    name = (name or "").strip()
    source = (source or "").strip()
    if not name or not source:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=EMPTY_FIELDS
        )

    image = await _read_image(file)
    record_oid = ObjectId()
    doc: dict = {
        "_id": record_oid,
        "type": TYPE_CASH_IN,
        "name": name,
        "source": source,
        "amount": amount,
        "datetime": _as_datetime(date),
        "orgId": org_oid,
        "imageMetadata": {},
    }
    uploaded_path: str | None = None
    if image is not None:
        data, mime, file_name = image
        uploaded_path = _storage_path(org_oid, record_oid, file_name)
        try:
            await supabase_ops.upload_cashin_image(uploaded_path, data, mime)
        except Exception:
            logger.exception("Proof upload failed for org %s", org_oid)
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY, detail=STORE_FAILED
            )
        doc["imageMetadata"] = {
            "storagePath": uploaded_path,
            "mimeType": mime,
            "size": len(data),
            "fileName": file_name,
        }
    try:
        await mongo.create(CASHFLOW_COLLECTION, doc)
    except Exception:
        # A failed insert must not leave an orphan file behind.
        await _drop_file(uploaded_path)
        raise
    return _to_out(doc)


@router.patch("/cashins/{record_id}")
async def update_cash_in(
    record_id: str,
    request: Request,
    name: str | None = Form(None, max_length=200),
    date: date | None = Form(None),
    amount: float | None = Form(None, ge=0, le=1e12),
    source: str | None = Form(None, max_length=200),
    removeImage: bool = Form(False),
    file: UploadFile | None = File(None),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    record_oid = _parse_record_id(record_id)
    record = await mongo.read(
        CASHFLOW_COLLECTION, {"_id": record_oid, "type": TYPE_CASH_IN}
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

    set_fields: dict = {}
    for key, value, trim in (("name", name, True), ("source", source, True)):
        if value is None:
            continue
        value = value.strip() if trim else value
        if not value:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=EMPTY_FIELDS
            )
        set_fields[key] = value
    if date is not None:
        set_fields["datetime"] = _as_datetime(date)
    if amount is not None:
        set_fields["amount"] = amount

    old_meta = record.get("imageMetadata") or {}
    new_path: str | None = None
    image = await _read_image(file)
    if image is not None:
        data, mime, file_name = image
        new_path = _storage_path(org_oid, record_oid, file_name)
        try:
            await supabase_ops.upload_cashin_image(new_path, data, mime)
        except Exception:
            logger.exception("Proof upload failed for record %s", record_oid)
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY, detail=STORE_FAILED
            )
        set_fields["imageMetadata"] = {
            "storagePath": new_path,
            "mimeType": mime,
            "size": len(data),
            "fileName": file_name,
        }
    elif removeImage and old_meta.get("storagePath"):
        set_fields["imageMetadata"] = {}

    if not set_fields:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=NO_FIELDS
        )

    try:
        await run_in_threadpool(
            mongo.db[CASHFLOW_COLLECTION].update_one,
            {"_id": record_oid},
            {"$set": set_fields},
        )
    except Exception:
        # The record still points at the OLD file; drop the orphan new one.
        await _drop_file(new_path)
        raise

    # Only once the record no longer points at it, remove the old file.
    # (A replacement always has a fresh random token in its path.)
    old_path = old_meta.get("storagePath")
    if old_path and set_fields.get("imageMetadata", old_meta).get("storagePath") != old_path:
        await _drop_file(old_path)

    updated = await mongo.read(
        CASHFLOW_COLLECTION, {"_id": record_oid, "type": TYPE_CASH_IN}
    )
    return _to_out(updated)


@router.post("/cashins/delete")
async def delete_cash_in(
    body: CashInDelete,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    org_oid = _parse_org_id(body.org_id)
    await _verify_org_owner(mongo, org_oid, owner_id)
    ids = []
    for rid in body.ids:
        try:
            ids.append(ObjectId(rid))
        except (InvalidId, TypeError):
            pass
    if not ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_RECORD_ID
        )
    query = {**_org_filter(org_oid), "_id": {"$in": ids}, "type": TYPE_CASH_IN}
    docs = await mongo.read_many(CASHFLOW_COLLECTION, query)
    result = await mongo.delete(CASHFLOW_COLLECTION, query)
    # Records first, files after: a stray private file is harmless, a
    # record pointing at a missing file is not.
    for doc in docs:
        await _drop_file((doc.get("imageMetadata") or {}).get("storagePath"))
    return {"deleted": result.deleted_count}


@router.get("/cashins/{record_id}/image")
async def cash_in_image(
    record_id: str,
    request: Request,
    ownerId: str | None = Query(None),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    record_oid = _parse_record_id(record_id)
    record = await mongo.read(
        CASHFLOW_COLLECTION, {"_id": record_oid, "type": TYPE_CASH_IN}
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
    meta = record.get("imageMetadata") or {}
    if not meta.get("storagePath"):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=NO_IMAGE
        )
    return await image_response(meta)
