"""Agent chat: conversations in MongoDB, assistant replies streamed from
the LLM over SSE."""

import json
import logging
import uuid
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.services import llm
from app.services.ai import history as ai_history
from app.services.llm import stream_chat_completion
from app.services.users import current_owner_id

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["agent"])

CONVERSATIONS_COLLECTION = "conversations"
HISTORY_WINDOW = 30  # messages sent to the LLM per turn


class CreateConversationRequest(BaseModel):
    orgId: str | None = None


class PostMessageRequest(BaseModel):
    text: str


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

    user_message = {
        "id": str(uuid.uuid4()),
        "role": "user",
        "text": text,
        "at": datetime.now(timezone.utc),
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

    llm_messages = [
        {"role": m["role"], "content": m["text"]}
        for m in history[-HISTORY_WINDOW:]
    ]

    async def event_stream():
        assembled = []
        try:
            async for delta in stream_chat_completion(llm_messages):
                assembled.append(delta)
                yield f"data: {json.dumps({'token': delta})}\n\n"
        except Exception as exc:
            logger.exception("LLM stream failed")
            yield f"data: {json.dumps({'error': str(exc)})}\n\n"
            return
        assistant_message = {
            "id": str(uuid.uuid4()),
            "role": "assistant",
            "text": "".join(assembled),
            "at": datetime.now(timezone.utc),
        }
        await mongo.update_one(
            CONVERSATIONS_COLLECTION,
            {"_id": doc["_id"]},
            {
                "$push": {"messages": assistant_message},
                "$set": {"status": "finished"},
            },
        )
        yield f"data: {json.dumps({'done': True})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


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
