"""End-to-end check of the cash in / cash flow API (doc 10) against local MongoDB.

Seeds a user/org plus cash-in and reimbursement records (fake Supabase
storage), then walks create (with/without image + 415/413/422 guards +
insert-failure file rollback), list + totals, PATCH (fields, image
replace/remove, no-fields), image route, bulk delete isolation, and
/api/cashflow (balance counting every reimbursement, pagination, 422),
plus the 400/401/403/404 guards.

Run from backend/: uv run python -m scripts.test_cashin_flow
"""

import io
import json
import sys

from fastapi.testclient import TestClient

from app.main import app
from app.services.mongodb.mongodb_ops import MongoService
from app.services.supabase import supabase_ops

OWNER = "cashin_owner_a"
OTHER = "cashin_owner_b"

mongo = MongoService()
mongo.connect()
assert mongo.client is not None, "MongoDB is not available"
db = mongo.db

# Wipe any fixtures left by a previous run of this script.
_prev_orgs = list(
    db.organizations.find({"ownerId": {"$in": [OWNER, OTHER]}}, {"_id": 1})
)
db.cashFlow.delete_many(
    {
        "orgId": {
            "$in": [o["_id"] for o in _prev_orgs]
            + [str(o["_id"]) for o in _prev_orgs]
        }
    }
)
db.organizations.delete_many({"ownerId": {"$in": [OWNER, OTHER]}})
db.user.delete_many({"userKey": {"$in": [OWNER, OTHER]}})
db.user.insert_one({"userKey": OWNER, "username": "cia"})
db.user.insert_one({"userKey": OTHER, "username": "cib"})

# ---- fakes --------------------------------------------------------------


FAKE_FILES: dict[str, bytes] = {}


class _FakeStorage:
    def upload(self, path, data, options):
        assert options.get("upsert") == "true"
        FAKE_FILES[path] = bytes(data)

    def remove(self, path):
        if path in FAKE_FILES:
            del FAKE_FILES[path]
        return True

    def download(self, path):
        if path not in FAKE_FILES:
            raise RuntimeError("missing object")
        return FAKE_FILES[path]


class _FakeBucket:
    def __init__(self, name):
        self.name = name

    def upload(self, path, data, options):
        _FakeStorage().upload(path, data, options)

    def remove(self, path):
        return _FakeStorage().remove(path)

    def download(self, path):
        return _FakeStorage().download(path)


class _FakeStorageRoot:
    def from_(self, name):
        return _FakeBucket(name)


supabase_ops._client = type(
    "FakeSupabase", (), {"storage": property(lambda self: _FakeStorageRoot())}
)()

from scripts._auth_stub import install as install_auth_stub
install_auth_stub(app)

IMG_BYTES = b"\x89PNG\r\n\x1a\n" + b"p" * 16

passed = []
failed = []


def check(label, condition, extra=""):
    if condition:
        passed.append(label)
    else:
        failed.append((label, extra))
        print(f"FAIL: {label} {extra}")


with TestClient(app, raise_server_exceptions=False) as client:
    A = {"sb_access": OWNER}
    B = {"sb_access": OTHER}

    org = client.post(
        "/api/organizations", json={"orgName": "Cashin Org", "ownerId": "x"}, cookies=A
    ).json()
    org_b = client.post(
        "/api/organizations", json={"orgName": "Cashin Other", "ownerId": "x"}, cookies=B
    ).json()

    C = "/api/cashins"

    def multipart(**fields):
        data = {}
        files = None
        if "file_bytes" in fields:
            files = {
                "file": (
                    fields.pop("file_name"),
                    io.BytesIO(fields.pop("file_bytes")),
                    fields.pop("file_type"),
                )
            }
        for key, value in fields.items():
            data[key] = value
        return data, files

    # -- guards --------------------------------------------------------------
    check("401 without cookie", client.get(f"{C}?orgId={org['id']}", cookies={}).status_code == 401)
    check(
        "foreign org 403/404",
        client.get(f"{C}?orgId={org['id']}", cookies=B).status_code in (403, 404),
    )
    check("bad org id 400", client.get(f"{C}?orgId=zzz", cookies=A).status_code == 400)

    # -- create: no image ----------------------------------------------------
    data, files = multipart(
        orgId=org["id"], name="Sponsorship", source="TechCorp", amount="100.5", date="2026-11-01"
    )
    r = client.post(C, data=data, files=files, cookies=A)
    check("create no image 201", r.status_code == 201, r.text)
    rec1 = r.json()
    check(
        "create out shape",
        rec1["name"] == "Sponsorship"
        and rec1["source"] == "TechCorp"
        and rec1["amount"] == 100.5
        and rec1["date"] == "2026-11-01"
        and rec1["type"] == "Cash in"
        and rec1["hasImage"] is False
        and rec1["imageMetadata"] == {}
        and "storagePath" not in json.dumps(rec1),
        json.dumps(rec1)[:400],
    )

    # -- create: with image --------------------------------------------------
    data, files = multipart(
        orgId=org["id"],
        name="Grant",
        source="Bursary",
        amount="250",
        date="2026-11-05",
        file_bytes=IMG_BYTES,
        file_name="proof.png",
        file_type="image/png",
    )
    r = client.post(C, data=data, files=files, cookies=A)
    check("create with image 201", r.status_code == 201, r.text)
    rec2 = r.json()
    check(
        "image metadata out",
        rec2["hasImage"] is True
        and rec2["imageMetadata"]["mimeType"] == "image/png"
        and rec2["imageMetadata"]["fileName"] == "proof.png"
        and rec2["imageMetadata"]["size"] == len(IMG_BYTES)
        and "storagePath" not in json.dumps(rec2),
        json.dumps(rec2)[:400],
    )
    stored_paths = [p for p in FAKE_FILES if p.startswith(f"{org['id']}/")]
    check("file stored once", len(stored_paths) == 1, str(stored_paths))

    # -- create guards -------------------------------------------------------
    data, files = multipart(
        orgId=org["id"],
        name="Bad type",
        source="x",
        amount="1",
        date="2026-11-01",
        file_bytes=IMG_BYTES,
        file_name="proof.svg",
        file_type="image/svg+xml",
    )
    r = client.post(C, data=data, files=files, cookies=A)
    check("create 415 bad type", r.status_code == 415 and "PNG" in r.json()["detail"], r.text)

    data, files = multipart(
        orgId=org["id"],
        name="Too big",
        source="x",
        amount="1",
        date="2026-11-01",
        file_bytes=b"x" * (10 * 1024 * 1024 + 1),
        file_name="big.png",
        file_type="image/png",
    )
    r = client.post(C, data=data, files=files, cookies=A)
    check("create 413 too large", r.status_code == 413, r.text)

    data, files = multipart(
        orgId=org["id"],
        name="  ",
        source="x",
        amount="1",
        date="2026-11-01",
    )
    r = client.post(C, data=data, files=files, cookies=A)
    check(
        "create 422 empty name",
        r.status_code == 422 and r.json()["detail"] == "name and source cannot be empty",
        r.text,
    )

    data, files = multipart(
        orgId=org["id"],
        name="Empty image",
        source="x",
        amount="1",
        date="2026-11-01",
        file_bytes=b"",
        file_name="empty.png",
        file_type="image/png",
    )
    r = client.post(C, data=data, files=files, cookies=A)
    check("create 422 empty image", r.status_code == 422 and "empty" in r.json()["detail"], r.text)

    # -- insert failure rolls the file back ----------------------------------
    real_create = app.state.mongo.create
    async def boom_create(collection, document):
        raise RuntimeError("boom")
    app.state.mongo.create = boom_create
    data, files = multipart(
        orgId=org["id"],
        name="Doomed",
        source="x",
        amount="1",
        date="2026-11-01",
        file_bytes=IMG_BYTES,
        file_name="doomed.png",
        file_type="image/png",
    )
    r = client.post(C, data=data, files=files, cookies=A)
    app.state.mongo.create = real_create
    check("insert failure 500", r.status_code == 500, r.text)
    check(
        "insert failure leaves no orphan file",
        len([p for p in FAKE_FILES if p.startswith(f"{org['id']}/")]) == 1,
        str(list(FAKE_FILES)),
    )

    # -- list ----------------------------------------------------------------
    r = client.get(f"{C}?orgId={org['id']}", cookies=A)
    check("list 200", r.status_code == 200, r.text)
    body = r.json()
    check(
        "list totals + newest first",
        body["count"] == 2
        and body["total"] == 350.5
        and body["records"][0]["id"] == rec2["id"]
        and body["records"][1]["id"] == rec1["id"],
        json.dumps(body)[:400],
    )

    # -- PATCH ---------------------------------------------------------------
    data, files = multipart(name="Grant (amended)", amount="300")
    r = client.patch(f"{C}/{rec2['id']}", data=data, files=files, cookies=A)
    check("patch fields 200", r.status_code == 200 and r.json()["name"] == "Grant (amended)" and r.json()["amount"] == 300.0, r.text)

    data, files = multipart(name="  ")
    r = client.patch(f"{C}/{rec2['id']}", data=data, files=files, cookies=A)
    check("patch 422 empty name", r.status_code == 422 and r.json()["detail"] == "name and source cannot be empty", r.text)

    data, files = multipart()
    r = client.patch(f"{C}/{rec2['id']}", data=data, files=files, cookies=A)
    check("patch 400 no fields", r.status_code == 400 and r.json()["detail"] == "No fields to update", r.text)

    # replace image: new path, old file removed after success
    old_path = [p for p in FAKE_FILES if p.startswith(f"{org['id']}/")][0]
    data, files = multipart(
        file_bytes=IMG_BYTES + b"v2", file_name="v2.png", file_type="image/png"
    )
    r = client.patch(f"{C}/{rec2['id']}", data=data, files=files, cookies=A)
    check("patch replace image 200", r.status_code == 200 and r.json()["hasImage"] is True, r.text)
    check("old file removed", old_path not in FAKE_FILES, old_path)
    check("new file stored", len([p for p in FAKE_FILES if p.startswith(f"{org['id']}/")]) == 1, str(list(FAKE_FILES)))
    new_path = [p for p in FAKE_FILES if p.startswith(f"{org['id']}/")][0]

    # removeImage
    data, files = multipart(removeImage="true")
    r = client.patch(f"{C}/{rec2['id']}", data=data, files=files, cookies=A)
    check(
        "patch removeImage 200",
        r.status_code == 200 and r.json()["hasImage"] is False and r.json()["imageMetadata"] == {},
        r.text,
    )
    check("removed file deleted", new_path not in FAKE_FILES, new_path)

    r = client.patch(f"{C}/{rec2['id']}", data={"name": "Foreign edit"}, cookies=B)
    check("patch foreign org 403/404", r.status_code in (403, 404), r.text)
    r = client.patch(f"{C}/{rec1['id']}", data={"name": "Stale"}, cookies=A)
    check("patch is fine after earlier 422", r.status_code == 200, r.text)
    r = client.patch(f"{C}/zzz", data={"name": "x"}, cookies=A)
    check("patch bad id 400", r.status_code == 400, r.text)
    r = client.patch(f"{C}/{org['id']}", data={"name": "x"}, cookies=A)
    check("patch unknown record 404", r.status_code == 404 and r.json()["detail"] == "Cash in record not found", r.text)

    # -- image route ---------------------------------------------------------
    r = client.get(f"{C}/{rec1['id']}/image", cookies=A)
    check("image 404 no proof", r.status_code == 404 and "no proof image" in r.json()["detail"], r.text)

    data, files = multipart(
        file_bytes=IMG_BYTES, file_name="again.png", file_type="image/png"
    )
    client.patch(f"{C}/{rec1['id']}", data=data, files=files, cookies=A)
    r = client.get(f"{C}/{rec1['id']}/image", cookies=A)
    check(
        "image bytes + headers",
        r.status_code == 200
        and r.content == IMG_BYTES
        and r.headers["content-type"].startswith("image/png")
        and r.headers["cache-control"] == "private, max-age=3600"
        and r.headers["x-content-type-options"] == "nosniff",
        f"{r.status_code} {dict(r.headers)}",
    )
    r = client.get(f"{C}/{rec1['id']}/image", cookies=B)
    check("image foreign org 403/404", r.status_code in (403, 404), r.text)
    r = client.get(f"{C}/{rec2['id']}/image", cookies=A)
    check("image 404 after removeImage", r.status_code == 404, r.text)

    # -- reimbursements for the summary --------------------------------------
    r = client.post(
        "/api/reimbursements",
        json={"orgId": org["id"], "name": "Paid out", "date": "2026-11-10", "teamInvolved": "Others", "amount": 50.25, "status": "Reimbursed"},
        cookies=A,
    )
    check("reimbursement 1 created", r.status_code == 201, r.text)
    r = client.post(
        "/api/reimbursements",
        json={"orgId": org["id"], "name": "Pending out", "date": "2026-11-12", "teamInvolved": "Others", "amount": 60.0, "status": "Not reimbursed"},
        cookies=A,
    )
    check("reimbursement 2 created", r.status_code == 201, r.text)

    # -- /api/cashflow -------------------------------------------------------
    r = client.get(f"/api/cashflow?orgId={org['id']}&limit=5&offset=0", cookies=A)
    check("cashflow 200", r.status_code == 200, r.text)
    flow = r.json()
    # Balance counts EVERY reimbursement (Reimbursed + Not reimbursed).
    check(
        "cashflow balance counts all reimbursements",
        flow["totalCashIn"] == 400.5
        and flow["totalReimbursement"] == 110.25
        and flow["balance"] == round(400.5 - 110.25, 2)
        and flow["cashInCount"] == 2
        and flow["reimbursementCount"] == 2
        and flow["total"] == 4
        and flow["hasMore"] is False,
        json.dumps(flow)[:500],
    )
    check(
        "cashflow newest first + detail fields",
        flow["history"][0]["name"] == "Pending out"
        and flow["history"][0]["kind"] == "Reimbursement"
        and flow["history"][0]["detail"] == "Others"
        and flow["history"][1]["name"] == "Paid out"
        and any(
            h["kind"] == "Cash in" and h["detail"] == "TechCorp" for h in flow["history"]
        ),
        json.dumps(flow["history"]),
    )

    r = client.get(f"/api/cashflow?orgId={org['id']}&limit=2&offset=0", cookies=A)
    flow = r.json()
    check(
        "cashflow pagination",
        len(flow["history"]) == 2 and flow["total"] == 4 and flow["hasMore"] is True,
        json.dumps(flow)[:300],
    )
    r = client.get(f"/api/cashflow?orgId={org['id']}&limit=2&offset=2", cookies=A)
    flow = r.json()
    check(
        "cashflow offset page",
        len(flow["history"]) == 2
        and flow["hasMore"] is False
        and flow["history"][0]["id"] != flow["history"][1]["id"],
        json.dumps(flow)[:300],
    )
    r = client.get(f"/api/cashflow?orgId={org['id']}&limit=0", cookies=A)
    check("cashflow limit 0 -> 422", r.status_code == 422, r.text)
    r = client.get(f"/api/cashflow?orgId={org['id']}&limit=101", cookies=A)
    check("cashflow limit 101 -> 422", r.status_code == 422, r.text)
    r = client.get(f"/api/cashflow?orgId={org['id']}&offset=-1", cookies=A)
    check("cashflow offset -1 -> 422", r.status_code == 422, r.text)
    r = client.get(f"/api/cashflow?orgId={org['id']}", cookies=B)
    check("cashflow foreign org 403/404", r.status_code in (403, 404), r.text)

    # -- bulk delete isolation -----------------------------------------------
    # A reimbursement record in the same org must never be deleted by
    # the cash-in delete route, and ids from another org are skipped.
    data, files = multipart(orgId=org_b["id"], name="Foreign", source="x", amount="9", date="2026-11-10")
    rb_cash = client.post(C, data=data, files=files, cookies=B).json()

    reimbursements_before = db.cashFlow.count_documents({"type": "Reimbursement"})
    r = client.post(
        f"{C}/delete",
        json={"orgId": org["id"], "ids": [rec1["id"], rb_cash["id"], "zzz"]},
        cookies=A,
    )
    check("delete only own cash-ins", r.status_code == 200 and r.json()["deleted"] == 1, r.text)
    check(
        "foreign cash-in survives",
        db.cashFlow.find_one({"name": "Foreign"}) is not None,
    )
    check(
        "reimbursements survive",
        db.cashFlow.count_documents({"type": "Reimbursement"}) == reimbursements_before,
    )
    check("proof files of deleted records removed", len([p for p in FAKE_FILES if p.startswith(f"{org['id']}/")]) == 0, str(list(FAKE_FILES)))

    r = client.post(f"{C}/delete", json={"orgId": org["id"], "ids": []}, cookies=A)
    check("delete empty ids 422", r.status_code == 422, r.text)
    r = client.post(f"{C}/delete", json={"orgId": org["id"], "ids": ["zzz"]}, cookies=A)
    check("delete all-bad ids 400", r.status_code == 400, r.text)

print(f"\n{len(passed)} passed, {len(failed)} failed")
sys.exit(1 if failed else 0)
