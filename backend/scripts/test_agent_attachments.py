"""End-to-end check of chat attachments and text-only/multimodal model
routing against the local MongoDB.

Monkeypatches stream_agent_reply with a fake that records the message
list and model, then walks: plain-text turn (text-only model), image
turn (multimodal + image_url blocks), PDF turn (markitdown markdown +
text-only model), mixed turn, validation guards, attachment metadata
persistence, and placeholder history on the next turn.

Run from backend/: uv run python -m scripts.test_agent_attachments
"""

import base64
import sys

from fastapi.testclient import TestClient

from app.main import app
from app.routers import agent as agent_router
from app.services import llm
from app.services.mongodb.mongodb_ops import MongoService
from scripts._auth_stub import install

OWNER = "attach_owner_a"

mongo = MongoService()
mongo.connect()
assert mongo.client is not None, "MongoDB is not available"
db = mongo.db

db.conversations.delete_many({"ownerId": OWNER})
db.user.delete_many({"userKey": OWNER})
db.user.insert_one({"userKey": OWNER, "username": "aoa"})

# ---- fake LLM stream ------------------------------------------------------

CALLS: list[dict] = []


async def fake_stream(messages, tools=None, system_prompt=None, model=None):
    CALLS.append(
        {
            "messages": messages,
            "tools": tools,
            "model": model,
            "system_prompt": system_prompt,
        }
    )
    yield {"token": "ok"}


agent_router.stream_agent_reply = fake_stream

install(app)


# ---- helpers ---------------------------------------------------------------

def make_pdf() -> bytes:
    content = b"BT /F1 12 Tf 72 720 Td (Total spent RM 42.50) Tj ET"
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = b"%PDF-1.4\n"
    offsets = []
    for i, o in enumerate(objs):
        offsets.append(len(out))
        out += str(i + 1).encode() + b" 0 obj\n" + o + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 " + str(len(objs) + 1).encode() + b"\n0000000000 65535 f \n"
    for off in offsets:
        out += str(off).zfill(10).encode() + b" 00000 n \n"
    out += (
        b"trailer\n<< /Size " + str(len(objs) + 1).encode()
        + b" /Root 1 0 R >>\nstartxref\n" + str(xref).encode() + b"\n%%EOF"
    )
    return out


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def new_conversation(client) -> str:
    r = client.post(
        "/api/conversations", json={"orgId": None}, cookies={"sb_access": OWNER}
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def send(client, conv_id: str, text: str, attachments: list | None = None):
    return client.post(
        f"/api/conversations/{conv_id}/messages",
        json={"text": text, "attachments": attachments or []},
        cookies={"sb_access": OWNER},
    )


def read_messages(client, conv_id: str) -> list[dict]:
    r = client.get(
        f"/api/conversations/{conv_id}", cookies={"sb_access": OWNER}
    )
    assert r.status_code == 200, r.text
    return r.json()["messages"]


def last_call() -> dict:
    assert CALLS, "no LLM call recorded"
    return CALLS[-1]


TEXT_MODEL = llm.GROQ_TEXT_ONLY_MODEL or llm.GROQ_MODEL
MULTIMODAL_MODEL = llm.GROQ_MODEL

checks = 0


def check(label: str, condition: bool, extra: str = ""):
    global checks
    assert condition, f"FAILED: {label} {extra}"
    checks += 1
    print(f"  ok: {label}")


IMG = {"name": "receipt.png", "mime": "image/png", "data": b64(b"\x89PNG fake")}
PDF = {"name": "report.pdf", "mime": "application/pdf", "data": b64(make_pdf())}

with TestClient(app) as client:

    # ---- 1. plain text turn -> text-only model, string content --------------

    print("plain-text turn")
    CALLS.clear()
    conv = new_conversation(client)
    r = send(client, conv, "How much did we spend?")
    assert r.status_code == 200, r.text
    call = last_call()
    check("text-only model selected", call["model"] == TEXT_MODEL, str(call["model"]))
    check(
        "content is a plain string",
        isinstance(call["messages"][-1]["content"], str),
        repr(type(call["messages"][-1]["content"])),
    )

    # ---- 2. image turn -> multimodal model + image_url blocks ----------------

    print("image turn")
    CALLS.clear()
    conv = new_conversation(client)
    r = send(client, conv, "What is in this image?", [IMG])
    assert r.status_code == 200, r.text
    call = last_call()
    check("multimodal model selected", call["model"] == MULTIMODAL_MODEL, str(call["model"]))
    content = call["messages"][-1]["content"]
    check("content is a block list", isinstance(content, list))
    text_blocks = [b for b in content if b.get("type") == "text"]
    image_blocks = [b for b in content if b.get("type") == "image_url"]
    check("one image block", len(image_blocks) == 1)
    check(
        "image block is a data URL",
        image_blocks[0]["image_url"]["url"].startswith("data:image/png;base64,"),
    )
    check("text preserved in first block", "What is in this image?" in text_blocks[0]["text"])

    # ---- 3. PDF turn -> markitdown markdown + text-only model ----------------

    print("pdf turn")
    CALLS.clear()
    conv = new_conversation(client)
    r = send(client, conv, "Summarize this report.", [PDF])
    assert r.status_code == 200, r.text
    call = last_call()
    check("text-only model for PDF", call["model"] == TEXT_MODEL, str(call["model"]))
    content = call["messages"][-1]["content"]
    check("PDF content stays a string", isinstance(content, str))
    check("converted markdown embedded", "Total spent RM 42.50" in content)
    check("attachment header present", "Attached file: report.pdf" in content)

    # ---- 4. mixed image + PDF -> multimodal model, both ----------------------

    print("mixed turn")
    CALLS.clear()
    conv = new_conversation(client)
    r = send(client, conv, "Check both files.", [IMG, PDF])
    assert r.status_code == 200, r.text
    call = last_call()
    check("multimodal model for mixed", call["model"] == MULTIMODAL_MODEL, str(call["model"]))
    content = call["messages"][-1]["content"]
    image_blocks = [b for b in content if b.get("type") == "image_url"]
    check("image block still present", len(image_blocks) == 1)
    check("PDF text inside text block", "Total spent RM 42.50" in content[0]["text"])

    # ---- 5. validation guards -------------------------------------------------

    print("validation guards")
    conv = new_conversation(client)

    five = [dict(IMG, name=f"i{n}.png") for n in range(5)]
    r = send(client, conv, "too many", five)
    check("5 attachments rejected", r.status_code == 400, r.text)

    r = send(client, conv, "bad type", [{"name": "a.txt", "mime": "text/plain", "data": b64(b"hi")}])
    check("wrong mime rejected", r.status_code == 400, r.text)

    big = b"x" * (5 * 1024 * 1024 + 1)
    r = send(client, conv, "too big", [{"name": "big.png", "mime": "image/png", "data": b64(big)}])
    check("oversize rejected", r.status_code == 400, r.text)

    r = send(client, conv, "bad b64", [{"name": "b.png", "mime": "image/png", "data": "!!!not-base64!!!"}])
    check("invalid base64 rejected", r.status_code == 400, r.text)

    r = client.post(
        f"/api/conversations/{conv}/messages",
        json={"text": "extra field", "attachments": [{"name": "x", "mime": "image/png", "data": "eA==", "evil": 1}]},
        cookies={"sb_access": OWNER},
    )
    check("unknown attachment field rejected", r.status_code == 422, r.text)

    r = send(client, conv, "")
    check("empty text still rejected", r.status_code == 400, r.text)

    messages_now = read_messages(client, conv)
    check("failed sends persist nothing", len(messages_now) == 0, str(len(messages_now)))

    # ---- 6. persistence: metadata on the user message -------------------------

    print("persistence")
    CALLS.clear()
    conv = new_conversation(client)
    r = send(client, conv, "Look at this.", [IMG, PDF])
    assert r.status_code == 200, r.text
    user_msg = read_messages(client, conv)[0]
    atts = user_msg.get("attachments")
    check("two attachments stored", len(atts or []) == 2)
    check("metadata only (no bytes)", all("data" not in a and "text" not in a for a in atts))
    check("mime/size stored", atts[0]["mime"] == "image/png" and atts[0]["size"] == len(b"\x89PNG fake"))

    # ---- 7. next turn: placeholders, no image blocks ---------------------------

    print("history placeholders")
    CALLS.clear()
    r = send(client, conv, "And now?")
    assert r.status_code == 200, r.text
    call = last_call()
    user_msgs = [m for m in call["messages"] if m["role"] == "user"]
    earlier = user_msgs[0]
    check("earlier turn stays a string", isinstance(earlier["content"], str))
    check("image placeholder present", "[image: receipt.png]" in earlier["content"])
    check("pdf placeholder present", "[pdf: report.pdf]" in earlier["content"])
    check("no image blocks resent", all(isinstance(m["content"], str) for m in user_msgs))

    # ---- 8. SSE still well-formed ----------------------------------------------

    print("sse shape")
    CALLS.clear()
    conv = new_conversation(client)
    r = send(client, conv, "plain again")
    assert r.status_code == 200, r.text
    body = r.text
    check("token event present", '"token": "ok"' in body)
    check("done event present", '"done": true' in body)

    # ---- cleanup -----------------------------------------------------------------

    db.conversations.delete_many({"ownerId": OWNER})
    db.user.delete_many({"userKey": OWNER})

print(f"\n{checks} checks passed")
sys.exit(0)
