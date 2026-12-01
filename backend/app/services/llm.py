"""Streaming LLM client (Groq, OpenAI-compatible API)."""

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
