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

# Receipt-scan fallback provider (doc 14/16): when the Groq call fails
# (bad request, quota, transport error) the same vision request goes to
# NVIDIA NIM's OpenAI-compatible endpoint.
NVIDIA_API_KEY = _env("NVIDIA_NIM_API_KEY")
NVIDIA_MODEL = _env("NVIDIA_NIM_MODEL", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning")
NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions"

# Agent-chat model split: chat turns without images run on a cheaper
# text-only model; image turns need the multimodal one. Same split on
# the NVIDIA fallback side.
GROQ_TEXT_ONLY_MODEL = _env("GROQ_TEXT_ONLY_MODEL")
NVIDIA_TEXT_ONLY_MODEL = _env("NVIDIA_NIM_TEXT_ONLY_MODEL")

SYSTEM_PROMPT = (
    "You are AI Treasurer's assistant, a careful helper for a club or "
    "small-organization finance workspace. Answer in GitHub-flavoured "
    "Markdown, keep replies concise, and never invent numbers: every "
    "figure you state MUST come from a tool result in this "
    "conversation. If a tool returns an error, says data is missing, "
    "or returns empty rows, tell the user exactly that and stop — do "
    "NOT estimate, guess, recall or fabricate any amount, name or "
    "record. If you have no data for the current organization, say so "
    "plainly."
)

# Agent-chat system prompt with the excel tool rules (doc 15).
AGENT_SYSTEM_PROMPT = (
    SYSTEM_PROMPT
    + " You have tools that read the user's real organization data "
    "(generate_report) and build spreadsheets (load_skill, "
    "generate_spreadsheet). When the user asks about their spending, "
    "budgets or financial records, call generate_report's data "
    "internally ONLY IF you need figures — but DO NOT create or send "
    "any spreadsheet file unless the user explicitly asks for one "
    "(words like spreadsheet, Excel, xlsx, file, download or export). "
    "For ordinary questions, answer in the chat itself: give the "
    "numbers or a bullet list directly in your reply and create no "
    "file. Only when the user explicitly asks for a spreadsheet: "
    "first call load_skill(\"excel\") and follow its guidance, use "
    "generate_report for real figures, and generate_spreadsheet only "
    "for tables you write yourself."
)

# Safety cap on tool-call rounds per user message.
MAX_TOOL_ROUNDS = 6


async def stream_chat_completion(messages: list[dict]) -> AsyncIterator[str]:
    """Yield assistant reply chunks, raising on transport/API errors."""
    async for event in stream_agent_reply(
        messages,
        tools=None,
        system_prompt=SYSTEM_PROMPT,
        model=GROQ_TEXT_ONLY_MODEL,
    ):
        if "token" in event:
            yield event["token"]


async def stream_agent_reply(
    messages: list[dict],
    tools: list[dict] | None = None,
    system_prompt: str = AGENT_SYSTEM_PROMPT,
    model: str | None = None,
) -> AsyncIterator[dict]:
    """Stream one agent-chat completion round.

    Yields ``{"token": str}`` for content deltas. When the model asks
    for tool calls, the (assembled) calls are yielded as
    ``{"tool_calls": [{"id", "name", "arguments"}]}`` and the stream
    ends — the caller executes them, appends the assistant tool_calls
    message plus the tool result messages, and re-invokes. The tool-
    call fragments arrive split across many stream chunks, so argument
    strings must be re-assembled by index before use.

    ``model`` selects text-only vs multimodal (the caller decides from
    the turn's attachments); the default is the multimodal GROQ_MODEL.
    When the Groq call fails before anything was yielded and a NVIDIA
    NIM key is configured, the same request is retried against the
    NVIDIA counterpart model (text-only ↔ text-only).
    """
    chosen = model or GROQ_MODEL
    emitted = False
    try:
        async for event in _stream_round(
            GROQ_API_KEY, GROQ_CHAT_URL, chosen, messages, tools, system_prompt
        ):
            emitted = True
            yield event
    except Exception:
        # Mid-stream failures cannot be retried without duplicating the
        # already-sent output; only retry when nothing was yielded.
        if emitted or not NVIDIA_API_KEY:
            raise
        fallback = _nvidia_counterpart(chosen)
        if fallback is None:
            raise
        logger.warning(
            "Groq agent stream failed before any output; retrying on "
            "NVIDIA NIM with %s",
            fallback,
            exc_info=True,
        )
        async for event in _stream_round(
            NVIDIA_API_KEY, NVIDIA_CHAT_URL, fallback, messages, tools, system_prompt
        ):
            yield event


def _nvidia_counterpart(groq_model: str | None) -> str | None:
    """Map the chosen Groq model to its NVIDIA NIM counterpart."""
    if groq_model == GROQ_TEXT_ONLY_MODEL:
        return NVIDIA_TEXT_ONLY_MODEL or NVIDIA_MODEL
    return NVIDIA_MODEL


async def _stream_round(
    api_key: str | None,
    url: str,
    model: str,
    messages: list[dict],
    tools: list[dict] | None,
    system_prompt: str,
) -> AsyncIterator[dict]:
    """One streaming round against one provider; no fallback here.

    If this raises before the first yield, the caller may safely retry
    on another provider; once events have been emitted the caller must
    not retry (the client would see duplicated output).
    """
    if not api_key:
        raise RuntimeError("LLM API key is not configured")
    payload = {
        "model": model,
        "stream": True,
        "messages": [
            {"role": "system", "content": system_prompt},
            *messages,
        ],
    }
    if tools:
        payload["tools"] = tools
        payload["tool_choice"] = "auto"
    headers = {"Authorization": f"Bearer {api_key}"}
    tool_fragments: dict[int, dict] = {}
    async with httpx.AsyncClient(timeout=90) as client:
        async with client.stream(
            "POST", url, json=payload, headers=headers
        ) as response:
            response.raise_for_status()
            async for line in response.aiter_lines():
                if not line.startswith("data:"):
                    continue
                data = line.removeprefix("data:").strip()
                if data == "[DONE]":
                    break
                try:
                    chunk = json.loads(data)
                except ValueError:
                    continue
                try:
                    choice = chunk["choices"][0]
                except (KeyError, IndexError):
                    continue
                delta = choice.get("delta") or {}
                content = delta.get("content")
                if content:
                    yield {"token": content}
                for call in delta.get("tool_calls") or []:
                    index = call.get("index", 0)
                    fragment = tool_fragments.setdefault(
                        index, {"id": None, "name": None, "arguments": ""}
                    )
                    if call.get("id"):
                        fragment["id"] = call["id"]
                    function = call.get("function") or {}
                    if function.get("name"):
                        fragment["name"] = function["name"]
                    if function.get("arguments"):
                        fragment["arguments"] += function["arguments"]
    if tool_fragments:
        calls = [
            {
                "id": fragment.get("id") or f"call_{index}",
                "name": fragment.get("name") or "",
                "arguments": fragment.get("arguments") or "",
            }
            for index, fragment in sorted(tool_fragments.items())
        ]
        yield {"tool_calls": calls}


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
    rasterizes them first and passes image/png bytes. Falls back to the
    NVIDIA NIM endpoint when the Groq call fails; `meta["provider"]`
    records which model actually answered.
    """
    if meta is not None:
        meta.pop("provider", None)
    try:
        return await _scan_with(
            GROQ_API_KEY, GROQ_MODEL, GROQ_CHAT_URL, name, mime, data, meta, "groq"
        )
    except Exception:
        if not NVIDIA_API_KEY:
            raise
        logger.warning(
            "Groq receipt scan failed; falling back to NVIDIA NIM",
            exc_info=True,
        )
        return await _scan_with(
            NVIDIA_API_KEY, NVIDIA_MODEL, NVIDIA_CHAT_URL,
            name, mime, data, meta, "nvidia",
        )


async def _scan_with(
    api_key: str | None,
    model: str,
    url: str,
    name: str,
    mime: str,
    data: bytes,
    meta: dict | None,
    provider: str,
) -> dict:
    if not api_key:
        raise RuntimeError("LLM API key is not configured")
    if meta is not None:
        # Audit metadata (doc 16): which model answered.
        meta["provider"] = provider
    encoded = base64.b64encode(data).decode("ascii")
    data_url = f"data:{mime};base64,{encoded}"
    payload = {
        "model": model,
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
    headers = {"Authorization": f"Bearer {api_key}"}
    async with httpx.AsyncClient(timeout=120) as client:
        response = await client.post(url, json=payload, headers=headers)
        response.raise_for_status()
        content = response.json()["choices"][0]["message"]["content"]
    return _parse_scan_result(content)


def _parse_scan_result(content: str) -> dict:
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
