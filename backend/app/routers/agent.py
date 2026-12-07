"""Agent chat: conversations in MongoDB, assistant replies streamed from
the LLM over SSE. Excel exports (doc 15) are built by agent tools,
uploaded to Supabase after the run and attached to the assistant turn."""

import base64
import json
import logging
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

from bson import ObjectId
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field

from app.services import llm
from app.services.ai import history as ai_history
from app.services.ai.excel import XLSX_MIME
from app.services.ai.tools import excel_tools
from app.services.llm import MAX_TOOL_ROUNDS, stream_agent_reply
from app.services.supabase import supabase_ops
from app.services.users import current_owner_id

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["agent"])

CONVERSATIONS_COLLECTION = "conversations"
HISTORY_WINDOW = 30  # messages sent to the LLM per turn
EXPORTS_COLLECTION = "ai.exportFiles"
EXPORT_DAYS = 30
FILE_NOTE = "_Note: {n} spreadsheet(s) could not be saved. Ask again to retry._"

# Chat attachments (doc 15 territory): images go to the multimodal
# model as image_url blocks; PDFs are converted to Markdown text by
# markitdown and treated as plain text. Only the current turn's images
# are sent — earlier turns keep a text placeholder.
IMAGE_MIMES = {"image/png", "image/jpeg", "image/webp", "image/gif"}
PDF_MIME = "application/pdf"
ATTACHMENT_MIMES = IMAGE_MIMES | {PDF_MIME}
MAX_ATTACHMENTS = 4
MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
PDF_PLACEHOLDER = '[Attached PDF "{name}" could not be read as text.]'
IMAGE_PLACEHOLDER = "[image: {name}]"
PDF_HISTORY_PLACEHOLDER = "[pdf: {name}]"


class AttachmentIn(BaseModel):
    model_config = {"extra": "forbid"}

    name: str = Field(min_length=1, max_length=200)
    mime: str
    data: str  # base64, no data: URL prefix


class CreateConversationRequest(BaseModel):
    orgId: str | None = None


class PostMessageRequest(BaseModel):
    model_config = {"extra": "forbid"}

    text: str
    attachments: list[AttachmentIn] = []
    # Client's currently selected organization. Preferred over the
    # conversation's stored orgId (old chats may have none stored).
    orgId: str | None = None


def _to_out(doc: dict, include_messages: bool = False) -> dict:
    out = {
        "id": str(doc["_id"]),
        "orgId": str(doc.get("orgId") or ""),
        "title": doc.get("title") or "New chat",
        "createdAt": doc.get("createdAt"),
        "status": doc.get("status") or "finished",
    }
    if include_messages:
        out["messages"] = doc.get("messages") or []
    return out


def _mongo(request: Request):
    mongo = request.app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database not available",
        )
    return mongo


async def _verify_conversation_owner(mongo, conversation_id: str, owner_id: str) -> dict:
    try:
        oid = ObjectId(conversation_id)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid conversation id",
        )
    doc = await mongo.read(CONVERSATIONS_COLLECTION, {"_id": oid})
    if doc is None or doc.get("ownerId") != owner_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Conversation not found",
        )
    return doc


@router.get("/conversations")
async def list_conversations(
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    docs = await mongo.read_many(
        CONVERSATIONS_COLLECTION,
        {"ownerId": owner_id},
        sort=[("createdAt", -1)],
    )
    return [_to_out(doc) for doc in docs]


@router.post("/conversations", status_code=status.HTTP_201_CREATED)
async def create_conversation(
    payload: CreateConversationRequest,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    doc = {
        "ownerId": owner_id,
        "orgId": payload.orgId or "",
        "title": "New chat",
        "status": "finished",
        "createdAt": datetime.now(timezone.utc),
        "messages": [],
    }
    await mongo.create(CONVERSATIONS_COLLECTION, doc)
    return _to_out(doc, include_messages=True)


@router.get("/conversations/{conversation_id}")
async def get_conversation(
    conversation_id: str,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    doc = await _verify_conversation_owner(mongo, conversation_id, owner_id)
    return _to_out(doc, include_messages=True)


@router.delete("/conversations/{conversation_id}", status_code=204)
async def delete_conversation(
    conversation_id: str,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    doc = await _verify_conversation_owner(mongo, conversation_id, owner_id)
    await mongo.delete(CONVERSATIONS_COLLECTION, {"_id": doc["_id"]})
    # Doc 15 §5.5: cascade the conversation's export files (records
    # first, then best-effort the stored objects — a stray private
    # file is harmless).
    ai_db = getattr(request.app.state, "ai_mongo", None)
    if ai_db is not None:
        try:
            records = await run_in_threadpool(
                lambda: list(
                    ai_db[EXPORTS_COLLECTION].find(
                        {"conversationId": doc["_id"]}
                    )
                )
            )
            await run_in_threadpool(
                lambda: ai_db[EXPORTS_COLLECTION].delete_many(
                    {"conversationId": doc["_id"]}
                )
            )
            await supabase_ops.delete_exports(
                [r.get("storagePath") for r in records if r.get("storagePath")]
            )
        except Exception:
            logger.exception("Could not cascade export files on delete")


async def _store_files(
    mongo, ai_db, owner_id: str, org_id, conversation_oid, made: list[dict]
) -> tuple[list[dict], int]:
    """Upload each built workbook and record it (doc 15 §5.3).

    Upload first, then insert the record, so a record never points at
    a missing file. Per-file failures are counted and reported to the
    user as a note on the reply; the turn still succeeds.
    """
    saved: list[dict] = []
    failed = 0
    if ai_db is None:
        failed = len(made)
    else:
        for item in made:
            file_oid = ObjectId()
            path = f"{owner_id}/{file_oid}.xlsx"
            try:
                await supabase_ops.upload_export(path, item["data"], XLSX_MIME)
                record = {
                    "_id": file_oid,
                    "userId": owner_id,
                    "orgId": org_id or None,
                    "conversationId": conversation_oid,
                    "name": item["name"],
                    "storagePath": path,
                    "size": len(item["data"]),
                    "kind": item["kind"],
                    "createdAt": datetime.now(timezone.utc),
                }
                await run_in_threadpool(
                    lambda: ai_db[EXPORTS_COLLECTION].insert_one(record)
                )
                saved.append(
                    {
                        "id": str(file_oid),
                        "name": item["name"],
                        "size": len(item["data"]),
                        "kind": item["kind"],
                    }
                )
            except Exception:
                failed += 1
                logger.exception("Could not save export %s", item["name"])
    return saved, failed


async def _run_tool_calls(ctx: dict, calls: list[dict]) -> list[dict]:
    """Execute the model's tool calls, returning tool-result messages."""
    results = []
    for call in calls:
        name = call.get("name") or ""
        handler = excel_tools.TOOL_HANDLERS.get(name)
        if handler is None:
            output = f"No tool named '{name}' is available."
        else:
            try:
                args = json.loads(call.get("arguments") or "{}")
            except ValueError:
                args = None
            if args is None or not isinstance(args, dict):
                output = "Invalid tool arguments; call again with valid JSON."
            else:
                try:
                    output = await handler(ctx, args)
                    if not isinstance(output, str):
                        output = json.dumps(output)
                except Exception:
                    logger.exception("Tool %s failed", name)
                    output = "The tool failed; tell the user and stop."
        results.append(
            {
                "role": "tool",
                "tool_call_id": call.get("id") or "call_0",
                "content": output,
            }
        )
    return results


def _validate_attachments(items: list[AttachmentIn]) -> None:
    if len(items) > MAX_ATTACHMENTS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"At most {MAX_ATTACHMENTS} attachments are allowed per message",
        )
    for item in items:
        if item.mime not in ATTACHMENT_MIMES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Attachment '{item.name}' has an unsupported type ({item.mime or 'unknown'})",
            )
        try:
            decoded_size = len(base64.b64decode(item.data, validate=True))
        except Exception:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Attachment '{item.name}' is not valid base64",
            )
        if decoded_size == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Attachment '{item.name}' is empty",
            )
        if decoded_size > MAX_ATTACHMENT_BYTES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Attachment '{item.name}' exceeds the 5 MB limit",
            )


def _pdf_to_markdown(name: str, data: bytes) -> str:
    """Convert PDF bytes to Markdown via markitdown (sync, threadpool)."""
    import io

    from markitdown import MarkItDown

    try:
        result = MarkItDown().convert_stream(io.BytesIO(data))
        text = (result.text_content or "").strip()
    except Exception:
        logger.exception("markitdown failed on PDF attachment %s", name)
        return PDF_PLACEHOLDER.format(name=name)
    if not text:
        return PDF_PLACEHOLDER.format(name=name)
    return (
        f"--- Attached file: {name} (converted from PDF) ---\n"
        f"{text}\n--- end of {name} ---"
    )


def _build_llm_messages(
    history: list[dict], current_message: dict, attachments: list[dict]
) -> tuple[list[dict], bool]:
    """Build the LLM message list for one chat turn.

    Returns (messages, has_images). Only the current user message
    carries image blocks; earlier turns' attachments become text
    placeholders (bytes are never persisted, so images cannot be
    re-sent on later turns). PDFs are converted to Markdown text and
    appended to the current message's content.
    """
    llm_messages = []
    for m in history[:-1]:
        content = m["text"]
        for att in m.get("attachments") or []:
            placeholder = (
                IMAGE_PLACEHOLDER.format(name=att["name"])
                if att.get("mime") in IMAGE_MIMES
                else PDF_HISTORY_PLACEHOLDER.format(name=att["name"])
            )
            content = f"{content}\n{placeholder}"
        llm_messages.append({"role": m["role"], "content": content})
    llm_messages.append({"role": "user", "content": current_message["text"]})

    images = [a for a in attachments if a["mime"] in IMAGE_MIMES]
    pdfs = [a for a in attachments if a["mime"] == PDF_MIME]
    if pdfs:
        for pdf in pdfs:
            llm_messages[-1]["content"] = (
                f"{llm_messages[-1]['content']}\n\n{pdf['text']}"
            )
    if images:
        blocks: list[dict] = [{"type": "text", "text": llm_messages[-1]["content"]}]
        for img in images:
            blocks.append(
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{img['mime']};base64,{img['data']}"},
                }
            )
        llm_messages[-1]["content"] = blocks
    return llm_messages, bool(images)


def _pick_model(has_images: bool) -> str | None:
    """Text-only turns use the cheaper text model; image turns need the
    multimodal one. Falls back to GROQ_MODEL when the text model is
    not configured."""
    if has_images:
        return llm.GROQ_MODEL
    return llm.GROQ_TEXT_ONLY_MODEL or llm.GROQ_MODEL


async def _prepare_attachments(items: list[AttachmentIn]) -> list[dict]:
    """Validate and decode attachments; PDFs become Markdown text."""
    _validate_attachments(items)
    prepared = []
    for item in items:
        data = base64.b64decode(item.data, validate=True)
        entry = {
            "name": item.name,
            "mime": item.mime,
            "size": len(data),
        }
        if item.mime == PDF_MIME:
            entry["text"] = await run_in_threadpool(
                _pdf_to_markdown, item.name, data
            )
        else:
            entry["data"] = base64.b64encode(data).decode("ascii")
        prepared.append(entry)
    return prepared


@router.post("/conversations/{conversation_id}/messages")
async def post_message(
    conversation_id: str,
    payload: PostMessageRequest,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    doc = await _verify_conversation_owner(mongo, conversation_id, owner_id)
    text = payload.text.strip()
    if not text:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Message text cannot be empty",
        )
    attachments = await _prepare_attachments(payload.attachments)

    # The chat's org scope: the client's currently selected org wins;
    # the conversation's stored one is the fallback. Persisted so later
    # turns (and the tools' org filter) always have a scope.
    org_id = payload.orgId or doc.get("orgId") or ""
    if payload.orgId and payload.orgId != str(doc.get("orgId") or ""):
        await mongo.update_one(
            CONVERSATIONS_COLLECTION,
            {"_id": doc["_id"]},
            {"$set": {"orgId": payload.orgId}},
        )

    user_message = {
        "id": str(uuid.uuid4()),
        "role": "user",
        "text": text,
        "at": datetime.now(timezone.utc),
        # Metadata only — image bytes are sent to the LLM on this turn
        # alone and never persisted.
        "attachments": [
            {"name": a["name"], "mime": a["mime"], "size": a["size"]}
            for a in attachments
        ],
    }
    # First user message names the conversation.
    title = doc.get("title") or "New chat"
    if title == "New chat":
        title = text[:40]
    history = [*(doc.get("messages") or []), user_message]
    await mongo.update_one(
        CONVERSATIONS_COLLECTION,
        {"_id": doc["_id"]},
        {
            "$push": {"messages": user_message},
            "$set": {"status": "in_progress", "title": title},
        },
    )

    llm_messages, has_images = _build_llm_messages(
        history[-HISTORY_WINDOW:], user_message, attachments
    )
    model = _pick_model(has_images)

    async def event_stream():
        assembled = []
        ctx = {
            "owner_id": owner_id,
            "org_id": org_id,
            "mongo": mongo,
            "files": [],
            "skills_loaded": set(),
        }
        pending_calls: list[dict] = []
        try:
            for round_index in range(MAX_TOOL_ROUNDS):
                use_tools = excel_tools.TOOL_SPECS
                async for event in stream_agent_reply(
                    llm_messages, use_tools, model=model
                ):
                    if "token" in event:
                        assembled.append(event["token"])
                        yield f"data: {json.dumps({'token': event['token']})}\n\n"
                    elif "tool_calls" in event:
                        pending_calls = event["tool_calls"]
                if not pending_calls:
                    break
                # Feed the model's tool request + results back for the
                # next round (arguments stay a raw JSON string).
                llm_messages.append(
                    {
                        "role": "assistant",
                        "content": "".join(assembled) or None,
                        "tool_calls": [
                            {
                                "id": call["id"],
                                "type": "function",
                                "function": {
                                    "name": call["name"],
                                    "arguments": call["arguments"],
                                },
                            }
                            for call in pending_calls
                        ],
                    }
                )
                tool_messages = await _run_tool_calls(ctx, pending_calls)
                llm_messages.extend(tool_messages)
                pending_calls = []
            else:
                # Too many rounds: force a plain reply without tools.
                async for event in stream_agent_reply(
                    llm_messages, tools=None, model=model
                ):
                    if "token" in event:
                        assembled.append(event["token"])
                        yield f"data: {json.dumps({'token': event['token']})}\n\n"
        except Exception as exc:
            logger.exception("LLM stream failed")
            yield f"data: {json.dumps({'error': str(exc)})}\n\n"
            return

        text = "".join(assembled)
        files, failed_count = await _store_files(
            mongo,
            getattr(request.app.state, "ai_mongo", None),
            owner_id,
            org_id,
            doc["_id"],
            ctx["files"],
        )
        if failed_count:
            text = (
                f"{text}\n\n{FILE_NOTE.format(n=failed_count)}" if text
                else FILE_NOTE.format(n=failed_count)
            )
        assistant_message = {
            "id": str(uuid.uuid4()),
            "role": "assistant",
            "text": text,
            "at": datetime.now(timezone.utc),
            "files": files,
        }
        await mongo.update_one(
            CONVERSATIONS_COLLECTION,
            {"_id": doc["_id"]},
            {
                "$push": {"messages": assistant_message},
                "$set": {"status": "finished"},
            },
        )
        yield f"data: {json.dumps({'done': True, 'files': files})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/agent/files/{file_id}")
async def download_export_file(
    file_id: str,
    request: Request,
    owner_id: str = Depends(current_owner_id),
):
    ai_db = getattr(request.app.state, "ai_mongo", None)
    if ai_db is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database not available",
        )
    try:
        oid = ObjectId(file_id)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="File not found"
        )
    # Missing and someone else's file return the SAME 404 — no
    # existence leak.
    record = await run_in_threadpool(
        lambda: ai_db[EXPORTS_COLLECTION].find_one({"_id": oid})
    )
    if record is None or record.get("userId") != owner_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="File not found"
        )
    try:
        data = await supabase_ops.download_export(record["storagePath"])
    except Exception:
        logger.exception("Could not download export %s", record.get("name"))
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Could not fetch the file",
        )
    name = record.get("name") or "spreadsheet.xlsx"
    ascii_name = name.encode("ascii", "replace").decode("ascii")
    return Response(
        content=data,
        media_type=XLSX_MIME,
        headers={
            "Content-Disposition": (
                f'attachment; filename="{ascii_name}"; '
                f"filename*=UTF-8''{quote(name)}"
            ),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


def sweep_expired_exports(ai_db) -> None:
    """Delete export records (and their files) older than EXPORT_DAYS.

    Blocking and best effort (doc 15 §5.5): called at startup only; a
    failure is logged and the files linger until the next start.
    """
    if ai_db is None:
        return
    try:
        cutoff = datetime.now(timezone.utc) - timedelta(days=EXPORT_DAYS)
        old = list(
            ai_db[EXPORTS_COLLECTION].find({"createdAt": {"$lt": cutoff}})
        )
        ai_db[EXPORTS_COLLECTION].delete_many(
            {"createdAt": {"$lt": cutoff}}
        )
    except Exception:
        logger.exception("Could not sweep expired export records")
        return
    paths = [r.get("storagePath") for r in old if r.get("storagePath")]
    if paths:
        try:
            supabase_ops._delete_many_sync(
                supabase_ops.EXPORTS_BUCKET, paths
            )
        except Exception:
            logger.exception("Could not delete expired export files")


@router.post("/agent/receipts/scan")
async def scan_receipt_file(
    request: Request,
    file: UploadFile = File(...),
    org_id: str = Form("", alias="orgId"),
    team_id: str = Form("", alias="teamId"),
    owner_id: str = Depends(current_owner_id),
):
    """Scan a picked file that is not yet a receipt (upload modal).

    Nothing is stored — no Mongo doc — but the scan IS logged to
    AIHistory (doc 16, trigger `upload_form`, no receipt attached).
    """
    from app.routers.google_drive import _render_pdf_first_page
    from fastapi.concurrency import run_in_threadpool

    content_type = file.content_type or "application/octet-stream"
    data = await file.read()
    if content_type == "application/pdf":
        data = await run_in_threadpool(_render_pdf_first_page, data)
        content_type = "image/png"
    meta: dict = {}

    async def _scan(scan_meta: dict):
        scan_meta["input"] = "image" if content_type.startswith("image/") else "pdf-page-image"
        return await llm.scan_receipt_image(
            file.filename or "receipt", content_type, data, scan_meta
        )

    file_ref = {
        "filename": file.filename or "receipt",
        "mimeType": file.content_type or "application/octet-stream",
        "size": len(data),
    }
    try:
        result, history_id = await ai_history.run_logged(
            request,
            {
                "owner_id": owner_id,
                "org_id": org_id,
                "team_id": team_id,
                "trigger": "upload_form",
                "run_id": None,
            },
            file_ref,
            None,
            _scan,
        )
    except HTTPException:
        raise
    except Exception:
        logger.exception("Unstored receipt scan failed")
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
