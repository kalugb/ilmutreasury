"""End-to-end check of the reimbursement API (doc 11) against local MongoDB.

Seeds a user/org/team plus local-upload receipts (fake Supabase
storage), then walks create / list + totals / PATCH team + receipts
semantics / link conflicts (409) / missing-receipt derivation /
amount lock / batch delete, plus the 400/401/403/404/422 guards.

Run from backend/: uv run python -m scripts.test_reimbursement_flow
"""

import io
import json
import sys

from bson import ObjectId
from fastapi.testclient import TestClient

from app.main import app
from app.services.mongodb.mongodb_ops import MongoService
from app.services.supabase import supabase_ops

OWNER = "reimb_owner_a"
OTHER = "reimb_owner_b"

mongo = MongoService()
mongo.connect()
assert mongo.client is not None, "MongoDB is not available"
db = mongo.db

def _team_ids_for(db, *owners):
    """Team ids (both forms) of orgs owned by the given owners."""
    orgs = list(
        db.organizations.find({"ownerId": {"$in": list(owners)}}, {"_id": 1})
    )
    org_forms = [o["_id"] for o in orgs] + [str(o["_id"]) for o in orgs]
    teams = list(db.departments.find({"orgId": {"$in": org_forms}}, {"_id": 1}))
    return [t["_id"] for t in teams] + [str(t["_id"]) for t in teams]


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
db.receipts.delete_many(
    {
        "departmentID": {
            "$in": _team_ids_for(db, OWNER, OTHER)
        }
    }
)
db.organizations.delete_many({"ownerId": {"$in": [OWNER, OTHER]}})
db.user.delete_many({"userKey": {"$in": [OWNER, OTHER]}})
db.user.insert_one({"userKey": OWNER, "username": "rua"})
db.user.insert_one({"userKey": OTHER, "username": "rub"})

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

IMG_BYTES = b"\x89PNG\r\n\x1a\n" + b"r" * 16

passed = []
failed = []


def check(label, condition, extra=""):
    if condition:
        passed.append(label)
    else:
        failed.append((label, extra))
        print(f"FAIL: {label} {extra}")


with TestClient(app) as client:
    A = {"sb_access": OWNER}
    B = {"sb_access": OTHER}

    org = client.post(
        "/api/organizations", json={"orgName": "Reimb Org", "ownerId": "x"}, cookies=A
    ).json()
    org_b = client.post(
        "/api/organizations", json={"orgName": "Other Org", "ownerId": "x"}, cookies=B
    ).json()
    team = client.post(
        "/api/teams",
        json={
            "orgId": org["id"],
            "name": "Team 1",
            "ownerId": "x",
            "budget": 100,
            "members": [{"name": "x", "role": "Member"}],
            "googleDriveFolderId": "folder123",
        },
        cookies=A,
    ).json()
    team_b = client.post(
        "/api/teams",
        json={"orgId": org_b["id"], "name": "Team B", "ownerId": "x", "budget": 0, "members": []},
        cookies=B,
    ).json()

    R = "/api/reimbursements"
    RC = f"/api/google-drive/teams/{team['id']}/receipts"

    # -- guards --------------------------------------------------------------
    check("401 without cookie", client.get(f"{R}?orgId={org['id']}", cookies={}).status_code == 401)
    check(
        "foreign org 403/404",
        client.get(f"{R}?orgId={org['id']}", cookies=B).status_code in (403, 404),
    )
    check("bad org id 400", client.get(f"{R}?orgId=zzz", cookies=A).status_code == 400)

    # -- local receipts to link ---------------------------------------------
    def upload(name, amount):
        return client.post(
            f"{RC}/upload",
            files={"file": (name, io.BytesIO(IMG_BYTES + name.encode()), "image/png")},
            data={"receiptName": name, "receiptAmount": amount},
            cookies=A,
        )

    r = upload("hardware.png", "12.5")
    check("upload 1 200", r.status_code == 200, r.text)
    rec1 = r.json()
    r = upload("software.png", "7.5")
    check("upload 2 200", r.status_code == 200, r.text)
    rec2 = r.json()

    # -- create --------------------------------------------------------------
    r = client.post(
        R,
        json={
            "orgId": org["id"],
            "name": "Hardware run",
            "date": "2026-11-20",
            "teamInvolvedId": team["id"],
            "amount": 20.0,
            "status": "Not reimbursed",
            "receiptInvolved": {"receiptIds": [rec1["googleDriveFileId"], rec2["googleDriveFileId"]]},
        },
        cookies=A,
    )
    check("create 201", r.status_code == 201, r.text)
    record = r.json()
    check(
        "create out shape",
        record["teamInvolvedId"] == team["id"]
        and record["teamInvolved"] == "Team 1"
        and record["status"] == "Not reimbursed"
        and record["date"] == "2026-11-20"
        and record["receiptInvolved"]["receiptIds"]
        == [rec1["googleDriveFileId"], rec2["googleDriveFileId"]]
        and record["receiptInvolved"]["receiptNames"] == ["hardware.png", "software.png"],
        json.dumps(record)[:400],
    )

    # -- link conflict: same receipt in another record ------------------------
    r = client.post(
        R,
        json={
            "orgId": org["id"],
            "name": "Conflict",
            "date": "2026-11-21",
            "teamInvolvedId": team["id"],
            "amount": 1.0,
            "receiptInvolved": {"receiptIds": [rec1["googleDriveFileId"]]},
        },
        cookies=A,
    )
    check("second record 409", r.status_code == 409, r.text)
    check(
        "conflict detail names record",
        "Hardware run" in (r.json().get("detail") or ""),
        r.text,
    )

    # -- receipt validation guards -------------------------------------------
    r = client.post(
        R,
        json={
            "orgId": org["id"], "name": "X", "date": "2026-11-21",
            "teamInvolvedId": team_b["id"], "amount": 1.0,
            "receiptInvolved": {"receiptIds": [rec1["googleDriveFileId"]]},
        },
        cookies=A,
    )
    check("foreign team 400", r.status_code == 400 and "Team not found" in r.text, r.text)

    r = client.post(
        R,
        json={
            "orgId": org["id"], "name": "X", "date": "2026-11-21",
            "teamInvolvedId": team["id"], "amount": 1.0,
            "receiptInvolved": {"receiptIds": ["no_such_receipt"]},
        },
        cookies=A,
    )
    check("unknown receipt 400", r.status_code == 400 and "belong" in r.text, r.text)

    r = client.post(
        R,
        json={
            "orgId": org["id"], "name": "X", "date": "2026-11-21",
            "teamInvolved": "External", "amount": 1.0,
            "receiptInvolved": {"receiptIds": [rec1["googleDriveFileId"]]},
        },
        cookies=A,
    )
    check("receipts with custom team 422", r.status_code == 422, r.text)

    r = client.post(
        R,
        json={"orgId": org["id"], "name": "X", "date": "2026-11-21", "teamInvolved": "  ", "amount": 1.0},
        cookies=A,
    )
    check("blank custom team 422", r.status_code == 422, r.text)

    r = client.post(
        R,
        json={"orgId": org["id"], "name": "   ", "date": "2026-11-21", "teamInvolved": "X", "amount": 1.0},
        cookies=A,
    )
    check("blank name 422", r.status_code == 422, r.text)

    # -- list + totals --------------------------------------------------------
    r = client.get(f"{R}?orgId={org['id']}", cookies=A)
    check("list 200", r.status_code == 200, r.text)
    data = r.json()
    check(
        "totals",
        data["totals"]["notReimbursed"] == 20.0
        and data["totals"]["reimbursed"] == 0
        and data["totals"]["notReimbursedCount"] == 1,
        json.dumps(data.get("totals")),
    )

    # -- receipts enriched with link state ------------------------------------
    lst = client.get(RC, cookies=A).json()
    linked = next(x for x in lst if x["googleDriveFileId"] == rec1["googleDriveFileId"])
    check(
        "receipt shows pending link",
        linked["reimbursement"] is not None
        and linked["reimbursement"]["name"] == "Hardware run"
        and linked["reimbursement"]["status"] == "Not reimbursed"
        and linked["reimbursed"] is False,
        json.dumps(linked)[:300],
    )

    # -- PATCH: status → Reimbursed locks the receipt amount -------------------
    r = client.patch(
        f"{R}/{record['id']}", json={"status": "Reimbursed"}, cookies=A
    )
    check("patch status 200", r.status_code == 200, r.text)
    check("patch status applied", r.json()["status"] == "Reimbursed", r.text)

    r = client.patch(
        f"{RC}/{rec1['googleDriveFileId']}",
        json={"receiptAmount": 99.0},
        cookies=A,
    )
    check("amount lock 409", r.status_code == 409 and "reimbursed" in r.text.lower(), r.text)

    r = client.get(RC, cookies=A).json()
    linked = next(x for x in r if x["googleDriveFileId"] == rec1["googleDriveFileId"])
    check("receipt now reimbursed", linked["reimbursed"] is True, json.dumps(linked)[:200])

    # -- PATCH: switch to a custom team clears receipts ------------------------
    r = client.patch(
        f"{R}/{record['id']}",
        json={"teamInvolvedId": None, "teamInvolved": "Others"},
        cookies=A,
    )
    check("switch to custom 200", r.status_code == 200, r.text)
    out = r.json()
    check(
        "custom team applied",
        out["teamInvolved"] == "Others"
        and out["teamInvolvedId"] is None
        and out["receiptInvolved"]["receiptIds"] == [],
        json.dumps(out)[:300],
    )
    check(
        "receipts released (no link)",
        all(x["reimbursement"] is None for x in client.get(RC, cookies=A).json()),
        "some receipts still linked",
    )

    # amount unlocked again
    r = client.patch(
        f"{RC}/{rec1['googleDriveFileId']}",
        json={"receiptAmount": 13.0},
        cookies=A,
    )
    check("amount unlocked after release", r.status_code == 200, r.text)

    # -- PATCH: back to real team, relink one receipt --------------------------
    r = client.patch(
        f"{R}/{record['id']}",
        json={
            "teamInvolvedId": team["id"],
            "receiptInvolved": {"receiptIds": [rec2["googleDriveFileId"]]},
        },
        cookies=A,
    )
    check("relink 200", r.status_code == 200, r.text)
    check(
        "relinked ids",
        r.json()["receiptInvolved"]["receiptIds"] == [rec2["googleDriveFileId"]],
        r.text,
    )

    # PATCH guard: receipts sent while custom team -> 422
    r = client.patch(
        f"{R}/{record['id']}",
        json={"receiptInvolved": {"receiptIds": [rec1["googleDriveFileId"]]}},
        cookies=A,
    )
    check("patch receipts with real team ok or blocked", r.status_code == 200, r.text)
    # rec1 is now in this record — the earlier conflict should flip.

    # -- delete linked receipt: 409 then confirm, then missing -----------------
    lst = client.get(RC, cookies=A).json()
    linked_keys = [x["googleDriveFileId"] for x in lst if x["reimbursement"]]
    r = client.post(
        f"{RC}/delete",
        json={"ids": linked_keys},
        cookies=A,
    )
    check("delete linked receipt 409", r.status_code == 409 and "Linked to" in r.text, r.text)

    r = client.post(
        f"{RC}/delete",
        json={"ids": linked_keys, "confirmLinked": True},
        cookies=A,
    )
    check("delete confirmed 200", r.status_code == 200, r.text)

    r = client.get(f"{R}?orgId={org['id']}", cookies=A).json()
    rec_out = next(x for x in r["records"] if x["id"] == record["id"])
    # The record holds hardware.png (rec1): its stored name shows as missing.
    check(
        "missing receipts derived",
        rec_out["receiptInvolved"]["missingReceiptIds"] == [rec1["googleDriveFileId"]]
        and rec_out["receiptInvolved"]["missingReceiptNames"] == ["hardware.png"]
        and rec_out["receiptInvolved"]["receiptNames"] == ["hardware.png"],
        json.dumps(rec_out)[:400],
    )

    # -- empty PATCH -> 400 ----------------------------------------------------
    r = client.patch(f"{R}/{record['id']}", json={}, cookies=A)
    check("empty patch 400", r.status_code == 400, r.text)
    r = client.patch(f"{R}/{record['id']}", json={"teamInvolved": None}, cookies=A)
    check("team null without rename keeps 400/422", r.status_code in (400, 422), r.text)

    # -- 404 / invalid ids ------------------------------------------------------
    r = client.patch(f"{R}/{str(ObjectId())}", json={"name": "x"}, cookies=A)
    check("patch unknown 404", r.status_code == 404, r.text)
    r = client.patch(f"{R}/zzz", json={"name": "x"}, cookies=A)
    check("patch invalid id 400", r.status_code == 400, r.text)

    # -- batch delete -----------------------------------------------------------
    ids = [x["id"] for x in client.get(f"{R}?orgId={org['id']}", cookies=A).json()["records"]]
    r = client.post(f"{R}/delete", json={"orgId": org["id"], "ids": ids}, cookies=A)
    check("batch delete 200", r.status_code == 200, r.text)
    check("batch delete count", r.json()["deleted"] == len(ids), r.text)
    r = client.get(f"{R}?orgId={org['id']}", cookies=A).json()
    check("list empty after delete", r["records"] == [], json.dumps(r)[:200])

    # deleting releases receipts (nothing linked left)
    lst = client.get(RC, cookies=A).json()
    check("no links after delete", all(x["reimbursement"] is None for x in lst), "still linked")

    # -- foreign org delete is a no-op ------------------------------------------
    r = client.post(
        f"{R}/delete", json={"orgId": org_b["id"], "ids": [str(ObjectId())]}, cookies=B
    )
    check("foreign delete ok 0 deleted", r.status_code == 200 and r.json()["deleted"] == 0, r.text)

# cleanup only this test's fixtures
db.cashFlow.delete_many({"orgId": {"$in": [org["id"], org_b["id"]]}})
db.receipts.delete_many(
    {"departmentID": {"$in": [ObjectId(team["id"]), ObjectId(team_b["id"])]}}
)
db.organizations.delete_many({"ownerId": {"$in": [OWNER, OTHER]}})
db.user.delete_many({"userKey": {"$in": [OWNER, OTHER]}})

print(f"\n{len(passed)} passed, {len(failed)} failed")
if failed:
    for label, extra in failed:
        print(f"  FAIL {label}: {extra[:200]}")
    sys.exit(1)
