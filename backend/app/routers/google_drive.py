"""Receipts management routes (doc 06).

Everything about a team's receipts lives under
`/api/google-drive/teams/{team_id}/receipts/...`, including local
uploads: Drive is only one of two receipt sources and the doc keeps
one URL space for both. Every route resolves the team through
`_team_ids`, which ties the team to the signed-in user via
`_verify_org_owner` (fail-closed, no existence leak).
"""

import hashlib
import io
import json
import logging
import os
from datetime import datetime, timezone

from bson import ObjectId
from bson.errors import InvalidId
from pymongo.errors import DuplicateKeyError
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response, StreamingResponse
from googleapiclient.errors import HttpError

from app.models.receipt import (
    DuplicateReviewIn,
    ReceiptDelete,
    ReceiptGroup,
    ReceiptUpdate,
)
from app.routers.teams import (
    COLLECTION_NAME,
    INVALID_TEAM_ID,
    NOT_AVAILABLE,
    RECEIPTS_COLLECTION,
    _parse_team_id,
    _verify_org_owner,
)
from app.services.ai import history as ai_history
from app.services import cache, llm
from app.services.google import drive_tokens
from app.services.supabase import supabase_ops
from app.services.mongodb.mongodb_ops import MongoService
from app.services.reimbursement import receipt_key, receipt_links
from app.services.users import current_owner_id

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/google-drive", tags=["receipts"])

TEAM_NOT_FOUND = "Team not found"
RECEIPT_NOT_FOUND = "Receipt not found"
NO_FOLDER = "Team has no Google Drive folder configured"
FOLDER_NOT_FOUND = (
    "Google Drive folder not found. Check this team's folder ID in "
    "Team Management."
)
NO_FOLDER_ACCESS = (
    "No access to this Google Drive folder. Share it with the "
    "connected Google account."
)
ONLY_LOCAL_DELETE = "Only local-upload receipts can be deleted"
CANNOT_FETCH_FILE = "Could not fetch the receipt file"
CANNOT_STORE_FILE = "Could not store the receipt file"
CANNOT_DELETE_FILE = "Could not delete the receipt file"
ONLY_IMAGE_PDF = "Preview is only available for image or PDF receipts"
UPLOAD_TYPES = (
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel",
)
DUPLICATE_CODE = "duplicate_receipt"

THUMB_TTL = 86400


def _mongo(request: Request) -> MongoService:
    mongo = request.app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=NOT_AVAILABLE
        )
    return mongo


async def _team_ids(request: Request, team_id: str, owner_id: str | None = None):
    """Resolve a team id to (team_oid, org_id, folder_id) for the caller.

    The single ownership gate for every route in this router: a
    foreign team is indistinguishable from a missing one. `owner_id`
    may be passed from a route's `Depends(current_owner_id)` to avoid
    re-resolving the session.
    """
    mongo = _mongo(request)
    team_oid = _parse_team_id(team_id)
    team = await mongo.read(COLLECTION_NAME, {"_id": team_oid})
    if team is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=TEAM_NOT_FOUND
        )
    org_id = team.get("orgId") or team.get("orgID")
    org_oid = org_id
    if not isinstance(org_oid, ObjectId):
        try:
            org_oid = ObjectId(org_oid)
        except Exception:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail=TEAM_NOT_FOUND
            )
    try:
        await _verify_org_owner(mongo, org_oid, owner_id)
    except HTTPException as exc:
        # A missing or foreign org is indistinguishable from a missing
        # team: fold every ownership failure into the same 404.
        if exc.status_code in (
            status.HTTP_403_FORBIDDEN,
            status.HTTP_404_NOT_FOUND,
        ):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail=TEAM_NOT_FOUND
            ) from exc
        raise
    folder_id = team.get("googleDriveFolderId") or team.get(
        "google_drive_folder_id"
    )
    return team_oid, org_id, folder_id


def _receipt_metadata(doc: dict) -> dict:
    raw = doc.get("receiptMetadata")
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except ValueError:
            return {}
    return {}


def _to_out(team_id, doc: dict) -> dict:
    meta = _receipt_metadata(doc)
    source = doc.get("createdFrom") or "google_drive"
    if source == "google_drive":
        date = (meta.get("modifiedTime") or "")[:10] or None
    else:
        created = doc.get("createdAt")
        date = (
            created.strftime("%Y-%m-%d")
            if hasattr(created, "strftime")
            else None
        )
    return {
        "id": str(doc["_id"]),
        "googleDriveFileId": receipt_key(doc),
        "receiptName": doc.get("receiptName") or "",
        "receiptAmount": doc.get("receiptAmount") or 0.0,
        "description": doc.get("description"),
        "label": doc.get("label"),
        "date": date,
        "source": source,
        "groupName": doc.get("groupName"),
        "groupSource": doc.get("groupSource"),
        "thumbnail": f"/api/google-drive/teams/{team_id}/receipts/"
        f"{receipt_key(doc)}/thumbnail",
        "reimbursed": False,
        "reimbursement": None,
        "duplicate": None,
        "_doc": doc,
    }


def _duplicate_pairs(candidates: list[dict]) -> dict:
    """Duplicate state per receipt key (doc 08, computed on read).

    A receipt is a duplicate candidate when another receipt in the
    same org shares its contentHash and neither has a review decision.
    Returns {key: {"status", "excluded", "of": <other doc>}}; receipts
    with a stored review keep their own status.
    """
    by_hash: dict[str, list[dict]] = {}
    for doc in candidates:
        hash_value = doc.get("contentHash")
        if hash_value:
            by_hash.setdefault(hash_value, []).append(doc)
    pairs: dict[str, dict] = {}
    for group in by_hash.values():
        if len(group) < 2:
            continue
        for doc in group:
            review = doc.get("duplicateReview")
            if review and review.get("status") in ("dismissed", "confirmed"):
                continue
            other = next(d for d in group if d["_id"] != doc["_id"])
            pairs[receipt_key(doc)] = {
                "status": "pending",
                "excluded": False,
                "of": other,
            }
    # Stored human decisions override the computed pending state.
    for doc in candidates:
        review = doc.get("duplicateReview")
        if review and review.get("status") in ("dismissed", "confirmed"):
            pairs[receipt_key(doc)] = {
                "status": review["status"],
                "excluded": review["status"] == "confirmed",
                "of": None,
            }
    return pairs


async def _org_hash_candidates(mongo, org_id, docs: list[dict]) -> list[dict]:
    """Org-wide receipts sharing any of the team's content hashes."""
    hashes = sorted({d["contentHash"] for d in docs if d.get("contentHash")})
    if not hashes:
        return list(docs)
    return await mongo.read_many(
        RECEIPTS_COLLECTION,
        {"orgID": {"$in": [org_id, str(org_id)]}, "contentHash": {"$in": hashes}},
    )


def _of_out(doc: dict) -> dict:
    """Minimal shape for `duplicate.of` (side-by-side compare)."""
    return {
        "id": str(doc["_id"]),
        "googleDriveFileId": receipt_key(doc),
        "receiptName": doc.get("receiptName") or "",
        "receiptAmount": doc.get("receiptAmount") or 0.0,
        "teamId": str(doc.get("departmentID")),
    }


async def _attach_state(mongo, team_id, org_id, outs: list[dict]) -> list[dict]:
    docs = [out.pop("_doc") for out in outs]
    keys = [out["googleDriveFileId"] for out in outs]
    candidates = await _org_hash_candidates(mongo, org_id, docs)
    pairs = _duplicate_pairs(candidates)
    links = await receipt_links(mongo, keys)
    of_docs = [p["of"] for p in pairs.values() if p.get("of")]
    of_links = (
        await receipt_links(mongo, [receipt_key(d) for d in of_docs])
        if of_docs
        else {}
    )
    for out in outs:
        dup = pairs.get(out["googleDriveFileId"])
        if dup is not None and dup.get("of") is not None:
            of_doc = dup["of"]
            of_key = receipt_key(of_doc)
            dup["of"] = _of_out(of_doc)
            dup["of"]["reimbursement"] = of_links.get(of_key)
        out["duplicate"] = dup
        link = links.get(out["googleDriveFileId"])
        out["reimbursement"] = link
        out["reimbursed"] = bool(link and link["status"] == "Reimbursed")
    return outs


def _cache_key(team_oid: ObjectId) -> str:
    return cache.key_builder(str(team_oid), "receipts")


# --- list ---------------------------------------------------------------


@router.get("/teams/{team_id}/receipts")
async def list_receipts(
    team_id: str,
    request: Request,
    refresh: bool = Query(False),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    team_oid, org_id, _ = await _team_ids(request, team_id, owner_id)
    key = _cache_key(team_oid)
    cached = None if refresh else cache.store.get(key)
    if cached is not None:
        docs = cached
    else:
        docs = await mongo.read_many(
            RECEIPTS_COLLECTION, {"departmentID": team_oid}
        )
        if docs:
            cache.store.set(key, [_to_plain(team_id, d) for d in docs])
        elif refresh:
            cache.store.delete(key)
    return await _attach_state(
        mongo, team_id, org_id, [_to_out(team_id, d) for d in docs]
    )


def _to_plain(team_id, doc: dict) -> dict:
    # Cached rows keep the raw Mongo doc (minus ObjectId-unsafe fields
    # are fine: json_util round-trips them) so derived state can be
    # recomputed on every read.
    doc = dict(doc)
    return doc


# --- sync ---------------------------------------------------------------


async def _run_sync(request: Request, team_id: str, owner_id: str | None = None) -> dict:
    mongo = _mongo(request)
    team_oid, org_id, folder_id = await _team_ids(request, team_id, owner_id)
    if not folder_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=NO_FOLDER
        )
    try:
        files = await drive_tokens.run_for_org(
            request, str(org_id), lambda drive: drive.get_folder_tree_with_groups(folder_id)
        )
    except HttpError as exc:
        if exc.resp.status in (400, 404):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=FOLDER_NOT_FOUND
            )
        if exc.resp.status == 403:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail=NO_FOLDER_ACCESS
            )
        raise

    inserted = updated = 0
    group_names: set[str] = set()
    for f in files:
        if not f.get("id"):
            continue
        group_name = f.get("groupName")
        match = {"departmentID": team_oid, "googleDriveFileId": f["id"]}
        set_fields = {
            "receiptName": f.get("name") or "",
            "receiptMetadata": json.dumps(
                {
                    "mimeType": f.get("mimeType"),
                    "size": f.get("size"),
                    "modifiedTime": f.get("modifiedTime"),
                    "thumbnailLink": f.get("thumbnailLink"),
                    "createdTime": f.get("createdTime"),
                }
            ),
            "contentHash": f.get("md5Checksum"),
        }
        insert_defaults = {
            "orgID": org_id,
            "createdAt": datetime.now(timezone.utc),
            "createdFrom": "google_drive",
            "receiptAmount": 0.0,
            "description": None,
            "label": None,
        }
        existing = await mongo.read(RECEIPTS_COLLECTION, match)
        if group_name:
            group_names.add(group_name)
            # Folder groups never override a manual grouping (doc 07).
            if existing is None or existing.get("groupSource") != "manual":
                set_fields["groupName"] = group_name
                set_fields["groupSource"] = "folder"
        elif existing is not None and existing.get("groupSource") == "folder":
            # The file left its folder: drop a folder-made group only;
            # manual groups and manual ungroups are untouched (doc 07).
            set_fields["groupName"] = None
            set_fields["groupSource"] = None
        matched, _ = await mongo.upsert_preserving(
            RECEIPTS_COLLECTION, match, set_fields, insert_defaults
        )
        if matched > 0:
            updated += 1
        else:
            inserted += 1

    # Hard delete: Drive receipts missing from the listing go away;
    # local uploads are never touched by sync.
    drive_ids = {f["id"] for f in files if f.get("id")}
    team_receipts = await mongo.read_many(
        RECEIPTS_COLLECTION, {"departmentID": team_oid}
    )
    stale = [
        doc
        for doc in team_receipts
        if doc.get("createdFrom") != "local_upload"
        and doc.get("googleDriveFileId")
        and doc["googleDriveFileId"] not in drive_ids
    ]
    deleted = 0
    for doc in stale:
        res = await mongo.delete(
            RECEIPTS_COLLECTION, {"_id": doc["_id"]}
        )
        deleted += res.deleted_count

    cache.store.delete(_cache_key(team_oid))
    return {
        "inserted": inserted,
        "updated": updated,
        "deleted": deleted,
        "total": len(files),
        "groups": len(group_names),
    }


@router.post("/teams/{team_id}/receipts/sync")
async def sync_receipts(
    team_id: str, request: Request, owner_id: str = Depends(current_owner_id)
):
    return await _run_sync(request, team_id, owner_id)


@router.post("/teams/{team_id}/receipts/sync/stream")
async def sync_receipts_stream(
    team_id: str, request: Request, owner_id: str = Depends(current_owner_id)
):
    # Resolve the team before opening the stream so 401/404 are real
    # HTTP errors, not SSE frames. POST-only so a typed URL cannot
    # trigger a write.
    await _team_ids(request, team_id, owner_id)

    async def event_stream():
        yield f"event: started\ndata: {json.dumps({'teamId': team_id})}\n\n"
        try:
            counts = await _run_sync(request, team_id, owner_id)
            yield f"event: done\ndata: {json.dumps(counts)}\n\n"
        except HTTPException as exc:
            payload = json.dumps({"detail": exc.detail, "status": exc.status_code})
            yield f"event: error\ndata: {payload}\n\n"
        except Exception:
            logger.exception("Drive sync failed for team %s", team_id)
            payload = json.dumps(
                {
                    "detail": "Sync failed. Check the Google Drive connection.",
                    "status": 500,
                }
            )
            yield f"event: error\ndata: {payload}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# --- manual field edits --------------------------------------------------


async def _find_receipt(mongo, team_oid: ObjectId, file_id: str) -> dict | None:
    doc = await mongo.read(
        RECEIPTS_COLLECTION,
        {"departmentID": team_oid, "googleDriveFileId": file_id},
    )
    if doc is not None:
        return doc
    try:
        oid = ObjectId(file_id)
    except (InvalidId, TypeError):
        return None
    return await mongo.read(
        RECEIPTS_COLLECTION, {"_id": oid, "departmentID": team_oid}
    )


@router.patch("/teams/{team_id}/receipts/{file_id}")
async def update_receipt(
    file_id: str,
    body: ReceiptUpdate,
    request: Request,
    team_id: str,
    history_id: str = Query("", alias="historyId"),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    team_oid, org_id, _ = await _team_ids(request, team_id, owner_id)
    fields = body.model_dump(exclude_none=True, by_alias=True)
    if not fields:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="No fields to update"
        )
    doc = await _find_receipt(mongo, team_oid, file_id)
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=RECEIPT_NOT_FOUND
        )
    if "receiptAmount" in fields:
        links = await receipt_links(mongo, [receipt_key(doc)])
        link = links.get(receipt_key(doc))
        if (
            link
            and link["status"] == "Reimbursed"
            and fields["receiptAmount"] != (doc.get("receiptAmount") or 0.0)
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    "This receipt is reimbursed in record '%s', so its "
                    "amount can't be changed. Set the record to Not "
                    "reimbursed first." % link["name"]
                ),
            )
    await mongo.update_one(
        RECEIPTS_COLLECTION, {"_id": doc["_id"]}, {"$set": fields}
    )
    if history_id:
        await ai_history.mark_applied(
            request,
            history_id,
            owner_id,
            org_id,
            receipt_key(doc),
            {key: value for key, value in fields.items() if value is not None},
        )
    cache.store.delete(_cache_key(team_oid))
    doc = await _find_receipt(mongo, team_oid, file_id)
    out = _to_out(team_id, doc)
    return (await _attach_state(mongo, team_id, org_id, [out]))[0]


# --- upload --------------------------------------------------------------


async def _reject_duplicate(mongo, org_id, file_hash: str) -> None:
    match = {"orgID": org_id, "contentHash": file_hash, "createdFrom": "local_upload"}
    existing = await mongo.read(RECEIPTS_COLLECTION, match)
    if existing is None:
        return
    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "code": DUPLICATE_CODE,
            "message": "This file is already a receipt.",
            "receiptId": str(existing["_id"]),
            "receiptName": existing.get("receiptName") or "",
        },
    )


@router.post("/teams/{team_id}/receipts/upload")
async def upload_receipt(
    request: Request,
    team_id: str,
    file: UploadFile = File(...),
    receipt_name: str = Form(..., alias="receiptName"),
    receipt_amount: float = Form(..., alias="receiptAmount"),
    description: str = Form(""),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    team_oid, org_id, _ = await _team_ids(request, team_id, owner_id)
    content_type = file.content_type or "application/octet-stream"
    if not (
        content_type.startswith("image/")
        or content_type in UPLOAD_TYPES
    ):
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Only image, PDF or Excel receipts can be uploaded",
        )
    if receipt_amount < 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Amount must be non-negative",
        )
    data = await file.read()
    file_hash = hashlib.md5(data).hexdigest()
    await _reject_duplicate(mongo, org_id, file_hash)

    now = datetime.now(timezone.utc)
    doc = {
        "contentHash": file_hash,
        "departmentID": team_oid,
        "orgID": org_id,
        "receiptName": receipt_name,
        "receiptAmount": float(receipt_amount),
        "description": description or None,
        "createdAt": now,
        "createdFrom": "local_upload",
        "label": None,
        "receiptMetadata": json.dumps(
            {"mimeType": content_type, "size": len(data)}
        ),
    }
    try:
        await mongo.create(RECEIPTS_COLLECTION, doc)
    except DuplicateKeyError:
        await _reject_duplicate(mongo, org_id, file_hash)
        raise

    ext = os.path.splitext(file.filename or "")[1]
    storage_path = f"{team_oid}/{doc['_id']}{ext}"
    try:
        await supabase_ops.upload_receipt(storage_path, data, content_type)
    except Exception:
        logger.exception(
            "Supabase upload failed for %s (bucket exists? service key valid?)",
            storage_path,
        )
        await mongo.delete(RECEIPTS_COLLECTION, {"_id": doc["_id"]})
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=CANNOT_STORE_FILE
        )
    await mongo.update_one(
        RECEIPTS_COLLECTION, {"_id": doc["_id"]}, {"$set": {"storagePath": storage_path}}
    )
    cache.store.delete(_cache_key(team_oid))
    doc = await mongo.read(RECEIPTS_COLLECTION, {"_id": doc["_id"]})
    out = _to_out(team_id, doc)
    return (await _attach_state(mongo, team_id, org_id, [out]))[0]


# --- delete (local only) -------------------------------------------------


@router.post("/teams/{team_id}/receipts/delete")
async def delete_receipts(
    body: ReceiptDelete,
    request: Request,
    team_id: str,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    team_oid, _, _ = await _team_ids(request, team_id, owner_id)

    # Validate everything first so a rejected request deletes nothing.
    docs: list[dict] = []
    for file_id in body.ids:
        doc = await _find_receipt(mongo, team_oid, file_id)
        if doc is None:
            continue  # unknown ids are skipped (idempotent)
        if doc.get("createdFrom") != "local_upload":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ONLY_LOCAL_DELETE,
            )
        docs.append(doc)

    links = await receipt_links(mongo, [receipt_key(d) for d in docs])
    linked = {receipt_key(d): links[receipt_key(d)] for d in docs if receipt_key(d) in links}
    if linked and not body.confirm_linked:
        lines = [
            "'%s' is in reimbursement record '%s' (%s)"
            % (d.get("receiptName") or "Receipt", link["name"], link["status"])
            for d, link in ((d, links[receipt_key(d)]) for d in docs if receipt_key(d) in links)
        ]
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Linked to reimbursement records: %s. Confirm to delete "
                "anyway." % "; ".join(lines)
            ),
        )

    deleted = 0
    for doc in docs:
        path = doc.get("storagePath")
        if path:
            ok = await supabase_ops.delete_receipt(path)
            if not ok:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=CANNOT_DELETE_FILE,
                )
            cache.store.delete(cache.key_builder(str(doc["_id"]), f"thumb:{path}"))
        await mongo.delete(RECEIPTS_COLLECTION, {"_id": doc["_id"]})
        deleted += 1
    cache.store.delete(_cache_key(team_oid))
    return {"deleted": deleted}


# --- thumbnail -----------------------------------------------------------


def _render_pdf_first_page(data: bytes) -> bytes:
    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument(data)
    try:
        page = pdf[0]
        bitmap = page.render(scale=2)
        image = bitmap.to_pil()
        buffer = io.BytesIO()
        image.save(buffer, "PNG")
        return buffer.getvalue()
    finally:
        pdf.close()


def _drive_image_bytes(drive, file_id: str, is_pdf: bool) -> bytes:
    data = drive.download_files_bytes(file_id)
    if is_pdf:
        return _render_pdf_first_page(data)
    return data


async def serve_receipt_thumbnail(
    request: Request, doc: dict, file_id: str
) -> Response:
    meta = _receipt_metadata(doc)
    mime = meta.get("mimeType") or "application/octet-stream"
    if not (mime.startswith("image/") or mime == "application/pdf"):
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=ONLY_IMAGE_PDF,
        )
    version = doc.get("storagePath") or meta.get("modifiedTime") or ""
    key = cache.key_builder(str(doc["_id"]), f"thumb:{version}")
    cached = cache.store.get_bytes(key)
    if cached is not None:
        return _thumb_response(cached, mime)

    is_pdf = mime == "application/pdf"
    try:
        if doc.get("createdFrom") == "local_upload":
            data = await supabase_ops.download_receipt(doc["storagePath"])
            if is_pdf:
                data = await run_in_threadpool(_render_pdf_first_page, data)
        else:
            data = await drive_tokens.run_for_org(
                request,
                str(doc.get("orgID")),
                _drive_image_bytes,
                file_id,
                is_pdf,
            )
    except HTTPException:
        raise
    except Exception:
        logger.exception("Thumbnail download failed for %s", file_id)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=CANNOT_FETCH_FILE
        )
    cache.store.set_bytes(key, data)
    return _thumb_response(data, mime)


def _thumb_response(data: bytes, mime: str) -> Response:
    content_type = "image/png" if mime == "application/pdf" else mime
    return Response(
        content=data,
        media_type=content_type,
        headers={"Cache-Control": "public, max-age=86400"},
    )


@router.get("/teams/{team_id}/receipts/{file_id}/thumbnail")
async def receipt_thumbnail(
    team_id: str,
    file_id: str,
    request: Request,
    size: str = "220",
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    team_oid, _, _ = await _team_ids(request, team_id, owner_id)
    doc = await _find_receipt(mongo, team_oid, file_id)
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=RECEIPT_NOT_FOUND
        )
    return await serve_receipt_thumbnail(request, doc, file_id)


# --- AI scan -------------------------------------------------------------


@router.post("/teams/{team_id}/receipts/{file_id}/scan")
async def scan_receipt(
    file_id: str,
    request: Request,
    team_id: str,
    owner_id: str = Depends(current_owner_id),
    trigger: str = Query("receipt_edit"),
    run_id: str = Query("", alias="runId"),
):
    mongo = _mongo(request)
    team_oid, org_id, _ = await _team_ids(request, team_id, owner_id)
    doc = await _find_receipt(mongo, team_oid, file_id)
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=RECEIPT_NOT_FOUND
        )
    meta = _receipt_metadata(doc)
    mime = meta.get("mimeType") or "application/octet-stream"
    try:
        if doc.get("createdFrom") == "local_upload":
            data = await supabase_ops.download_receipt(doc["storagePath"])
            if mime == "application/pdf":
                data = await run_in_threadpool(_render_pdf_first_page, data)
                mime = "image/png"
        else:
            def _fetch(drive):
                raw = drive.download_files_bytes(file_id)
                if mime == "application/pdf":
                    return _render_pdf_first_page(raw), "image/png"
                return raw, mime

            data, mime = await drive_tokens.run_for_org(
                request, str(doc.get("orgID")), _fetch
            )
    except HTTPException:
        raise
    except Exception:
        logger.exception("Scan download failed for %s", file_id)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=CANNOT_FETCH_FILE
        )

    async def _scan(meta: dict):
        meta["input"] = "image" if mime.startswith("image/") else "pdf-page-image"
        return await llm.scan_receipt_image(
            doc.get("receiptName") or file_id, mime, data, meta
        )

    receipt_ref = {
        "receiptId": receipt_key(doc),
        "name": doc.get("receiptName") or "",
        "source": "local_upload" if doc.get("createdFrom") == "local_upload" else "google",
    }
    file_ref = {
        "filename": doc.get("receiptName") or file_id,
        "mimeType": mime,
        "size": len(data),
    }
    try:
        result, history_id = await ai_history.run_logged(
            request,
            {
                "owner_id": owner_id,
                "org_id": org_id,
                "team_id": team_oid,
                "trigger": trigger,
                "run_id": run_id,
            },
            file_ref,
            receipt_ref,
            _scan,
        )
    except Exception:
        logger.exception("Receipt scan failed for %s", file_id)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Could not scan this receipt.",
        )
    return {
        "receiptName": result.get("receiptName"),
        "receiptAmount": result.get("receiptAmount"),
        "description": result.get("description"),
        "historyId": history_id,
    }


# --- groups (doc 07) -----------------------------------------------------


@router.post("/teams/{team_id}/receipts/group")
async def group_receipts(
    body: ReceiptGroup,
    request: Request,
    team_id: str,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    team_oid, _, _ = await _team_ids(request, team_id, owner_id)
    # Blank/null name = ungroup (doc 07).
    name = (body.name or "").strip() or None

    docs = [
        await _find_receipt(mongo, team_oid, file_id)
        for file_id in dict.fromkeys(body.ids)
    ]
    if any(doc is None for doc in docs):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Some receipts were not found in this team",
        )

    if name is not None:
        # Reuse the stored spelling of an existing group with the same
        # case-insensitive name (doc 07).
        existing = await mongo.read_many(
            RECEIPTS_COLLECTION,
            {"departmentID": team_oid, "groupName": {"$ne": None}},
        )
        for doc in existing:
            if (doc.get("groupName") or "").casefold() == name.casefold():
                name = doc["groupName"]
                break

    result = await mongo.update(
        RECEIPTS_COLLECTION,
        {"_id": {"$in": [doc["_id"] for doc in docs]}},
        {"$set": {"groupName": name, "groupSource": "manual"}},
    )
    cache.store.delete(_cache_key(team_oid))
    return {"updated": result.matched_count, "groupName": name}


# --- duplicate review / check (doc 08) -----------------------------------


@router.post("/teams/{team_id}/receipts/duplicate-check")
async def duplicate_check(
    request: Request,
    team_id: str,
    file: UploadFile = File(...),
    owner_id: str = Depends(current_owner_id),
):
    """Pre-upload duplicate check: does this file already exist in the org?"""
    mongo = _mongo(request)
    team_oid, org_id, _ = await _team_ids(request, team_id, owner_id)
    data = await file.read()
    file_hash = hashlib.md5(data).hexdigest()
    existing = await mongo.read(
        RECEIPTS_COLLECTION,
        {"orgID": {"$in": [org_id, str(org_id)]}, "contentHash": file_hash},
    )
    if existing is None:
        return None
    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "code": DUPLICATE_CODE,
            "message": "This file is already a receipt.",
            "receiptId": str(existing["_id"]),
            "receiptName": existing.get("receiptName") or "",
        },
    )


@router.post("/teams/{team_id}/receipts/{file_id}/duplicate-review")
async def duplicate_review(
    file_id: str,
    body: DuplicateReviewIn,
    request: Request,
    team_id: str,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    team_oid, org_id, _ = await _team_ids(request, team_id, owner_id)
    doc = await _find_receipt(mongo, team_oid, file_id)
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=RECEIPT_NOT_FOUND
        )
    review = {
        "status": body.status,
        "hash": doc.get("contentHash"),
        "reviewedAt": datetime.now(timezone.utc),
    }
    await mongo.update_one(
        RECEIPTS_COLLECTION,
        {"_id": doc["_id"]},
        {"$set": {"duplicateReview": review}},
    )
    cache.store.delete(_cache_key(team_oid))
    doc = await _find_receipt(mongo, team_oid, file_id)
    out = _to_out(team_id, doc)
    return (await _attach_state(mongo, team_id, org_id, [out]))[0]
