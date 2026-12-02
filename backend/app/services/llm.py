"""Streaming LLM client (Groq, OpenAI-compatible API)."""

import base64
import json
import logging
from typing import AsyncIterator

import httpx

from app.config import _env

logger = logging.getLogger(__name__)

GROQ_API_KEY = _env("GROQ_API_KEY")
GROQ_MODEL = _env("GROQ_MODEL", "llama-3.3-70b-versatile")
GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"

SYSTEM_PROMPT = (
    "You are AI Treasurer's assistant, a careful helper for a club or "
    "small-organization finance workspace. Answer in GitHub-flavoured "
    "Markdown, keep replies concise, and never invent numbers: if you "
    "have no data for the current organization, say so plainly."
)


async def stream_chat_completion(messages: list[dict]) -> AsyncIterator[str]:
    """Yield assistant reply chunks, raising on transport/API errors."""
    if not GROQ_API_KEY:
        raise RuntimeError("LLM API key is not configured")
    payload = {
        "model": GROQ_MODEL,
        "stream": True,
        "messages": [{"role": "system", "content": SYSTEM_PROMPT}, *messages],
    }
    headers = {"Authorization": f"Bearer {GROQ_API_KEY}"}
    async with httpx.AsyncClient(timeout=90) as client:
        async with client.stream(
            "POST", GROQ_CHAT_URL, json=payload, headers=headers
        ) as response:
            response.raise_for_status()
            async for line in response.aiter_lines():
                if not line.startswith("data:"):
                    continue
                data = line.removeprefix("data:").strip()
                if data == "[DONE]":
                    return
                # Extract the delta text; non-content chunks are skipped.
                try:
                    chunk = json.loads(data)
                    delta = chunk["choices"][0]["delta"].get("content")
                except (ValueError, KeyError, IndexError):
                    continue
                if delta:
                    yield delta


SCAN_SYSTEM_PROMPT = (
    "You read receipts for a small-organization treasurer. Given a "
    "receipt image or PDF, extract the details as JSON with exactly "
    "these keys: receiptName (a short label for the receipt, or null), "
    "receiptAmount (a non-negative float in the receipt's currency, or "
    "null if not readable), description (a one-line summary of what it "
    "was for, or null). Reply with ONLY the JSON object, no markdown, "
    "no explanations. Never guess numbers you cannot read."
)


async def scan_receipt_image(
    name: str, mime: str, data: bytes, meta: dict | None = None
) -> dict:
    """Extract receipt fields from an image/PDF via the vision model.

    PDFs cannot be sent directly to the vision endpoint; the caller
    rasterizes them first and passes image/png bytes.
    """
    if not GROQ_API_KEY:
        raise RuntimeError("LLM API key is not configured")
    if meta is not None:
        # Audit metadata (doc 16): which model answered.
        meta["provider"] = "groq"
    encoded = base64.b64encode(data).decode("ascii")
    data_url = f"data:{mime};base64,{encoded}"
    payload = {
        "model": GROQ_MODEL,
        "stream": False,
        "messages": [
            {"role": "system", "content": SCAN_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": f"File name: {name}"},
                    {"type": "image_url", "image_url": {"url": data_url}},
                ],
            },
        ],
        "response_format": {"type": "json_object"},
    }
    headers = {"Authorization": f"Bearer {GROQ_API_KEY}"}
    async with httpx.AsyncClient(timeout=120) as client:
        response = await client.post(
            GROQ_CHAT_URL, json=payload, headers=headers
        )
        response.raise_for_status()
        content = response.json()["choices"][0]["message"]["content"]
    try:
        parsed = json.loads(content)
    except ValueError:
        return {}
    result = {
        "receiptName": parsed.get("receiptName"),
        "receiptAmount": parsed.get("receiptAmount"),
        "description": parsed.get("description"),
    }
    for key, value in list(result.items()):
        if value is not None and not isinstance(value, (str, int, float)):
            result[key] = None
    if isinstance(result["receiptAmount"], str):
        try:
            result["receiptAmount"] = float(result["receiptAmount"])
        except ValueError:
            result["receiptAmount"] = None
    if result["receiptAmount"] is not None and result["receiptAmount"] < 0:
        result["receiptAmount"] = None
    return result
