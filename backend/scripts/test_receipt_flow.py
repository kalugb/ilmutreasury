"""End-to-end check of the receipts API against the local MongoDB.

Seeds a user/org/team, monkeypatches Supabase storage and the Drive
service with fakes, and walks upload / list / PATCH (amount lock) /
duplicate-check / review / group / delete, plus sync insert, update,
manual-field preservation and hard delete.

Run from backend/: uv run python -m scripts.test_receipt_flow
"""

import io
import json
import sys
from datetime import datetime, timezone

from bson import ObjectId
from fastapi.testclient import TestClient

from app.main import app
from app.routers import google_drive
from app.services import cache
from app.services.mongodb.mongodb_ops import MongoService
from app.services.supabase import supabase_ops

OWNER = "receipt_owner_a"
OTHER = "receipt_owner_b"

mongo = MongoService()
mongo.connect()
assert mongo.client is not None, "MongoDB is not available"
db = mongo.db

db.organizations.delete_many({"ownerId": {"$in": [OWNER, OTHER]}})
db.user.delete_many({"userKey": {"$in": [OWNER, OTHER]}})
db.user.insert_one({"userKey": OWNER, "username": "roa"})
db.user.insert_one({"userKey": OTHER, "username": "rob"})

# ---- fakes --------------------------------------------------------------

FAKE_FILES: dict[str, bytes] = {}


class _FakeStorage:
    def upload(self, path, data, options):
        assert options.get("upsert") == "true"
        FAKE_FILES[path] = bytes(data)

    def remove(self, path):
        FAKE_FILES.pop(path, None)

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
        _FakeStorage().remove(path)

    def download(self, path):
        return _FakeStorage().download(path)


class _FakeStorageRoot:
    def from_(self, name):
        return _FakeBucket(name)


supabase_ops._client = type(
    "FakeSupabase", (), {"storage": property(lambda self: _FakeStorageRoot())}
)()

DRIVE_FILES = [
    {
        "id": "drive_file_1",
        "name": "receipt1.jpg",
        "mimeType": "image/jpeg",
        "size": "11",
        "modifiedTime": "2026-11-01T10:00:00Z",
        "createdTime": "2026-11-01T10:00:00Z",
        "thumbnailLink": None,
        "md5Checksum": "aaa111",
        "groupName": "November",
    },
    {
        "id": "drive_file_2",
        "name": "receipt2.pdf",
        "mimeType": "application/pdf",
        "size": "22",
        "modifiedTime": "2026-11-02T10:00:00Z",
        "createdTime": "2026-11-02T10:00:00Z",
        "thumbnailLink": None,
        "md5Checksum": "bbb222",
    },
]


class _FakeDrive:
    def get_folder_tree_with_groups(self, folder_id):
        return [dict(f) for f in DRIVE_FILES]

    def download_files_bytes(self, file_id):
        for f in DRIVE_FILES:
            if f["id"] == file_id:
                return b"drive-bytes-" + file_id.encode()
        raise RuntimeError("no such drive file")


from scripts._auth_stub import install as install_auth_stub
install_auth_stub(app)

# Patch drive resolution so run_for_org uses our fake service.
import app.services.google.drive_tokens as drive_tokens

drive_tokens._services[OWNER] = _FakeDrive()

IMG_BYTES = b"\x89PNG\r\n\x1a\n" + b"0" * 16  # any bytes; hash is what matters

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
        "/api/organizations", json={"orgName": "Receipts Org", "ownerId": "x"}, cookies=A
    ).json()
    org_b = client.post(
        "/api/organizations", json={"orgName": "Other Org", "ownerId": "x"}, cookies=B
    ).json()
    team = client.post(
        "/api/teams",
        json={
            "orgId": org["id"],
            "name": "Team 1", "ownerId": "x",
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

    R = f"/api/google-drive/teams/{team['id']}/receipts"

    # -- guards -----------------------------------------------------------
    check("401 without cookie", client.get(R, cookies={}).status_code == 401)
    check(
        "foreign team is 404",
        client.get(R, cookies=B).status_code == 404,
    )
    check(
        "invalid team id 400",
        client.get("/api/google-drive/teams/zzz/receipts", cookies=A).status_code
        == 400,
    )

    # -- empty list -------------------------------------------------------
    r = client.get(R, cookies=A)
    check("empty list 200 []", r.status_code == 200 and r.json() == [], r.text)

    # -- sync: insert + group ---------------------------------------------
    r = client.post(f"{R}/sync", cookies=A)
    check("sync 200", r.status_code == 200, r.text)
    counts = r.json()
    check(
        "sync counts",
        counts["inserted"] == 2
        and counts["updated"] == 0
        and counts["deleted"] == 0
        and counts["groups"] == 1,
        json.dumps(counts),
    )

    lst = client.get(R, cookies=A).json()
    check("list has 2", len(lst) == 2, json.dumps(lst)[:300])
    r1 = next(x for x in lst if x["googleDriveFileId"] == "drive_file_1")
    check("drive fields", r1["source"] == "google_drive" and r1["date"] == "2026-11-01")
    check("folder group attached", r1["groupName"] == "November" and r1["groupSource"] == "folder")
    check("amount default 0", r1["receiptAmount"] == 0.0)

    # -- PATCH manual fields ----------------------------------------------
    r = client.patch(
        f"{R}/drive_file_1",
        json={"receiptAmount": 25.5, "label": "Lunch", "description": "team lunch"},
        cookies=A,
    )
    check("patch 200", r.status_code == 200, r.text)
    out = r.json()
    check(
        "patch applied",
        out["receiptAmount"] == 25.5 and out["label"] == "Lunch",
        json.dumps(out)[:200],
    )
    r = client.patch(f"{R}/drive_file_1", json={}, cookies=A)
    check("empty patch 400", r.status_code == 400)
    r = client.patch(f"{R}/nope", json={"label": "x"}, cookies=A)
    check("patch unknown 404", r.status_code == 404)

    # -- re-sync preserves manual fields -----------------------------------
    DRIVE_FILES[0]["name"] = "receipt1_renamed.jpg"
    counts = client.post(f"{R}/sync", cookies=A).json()
    check(
        "resync counts",
        counts["updated"] == 2 and counts["inserted"] == 0 and counts["deleted"] == 0,
        json.dumps(counts),
    )
    lst = client.get(R, cookies=A).json()
    r1 = next(x for x in lst if x["googleDriveFileId"] == "drive_file_1")
    check(
        "manual fields survive resync",
        r1["receiptName"] == "receipt1_renamed.jpg"
        and r1["receiptAmount"] == 25.5
        and r1["label"] == "Lunch",
        json.dumps(r1)[:300],
    )

    # -- sync hard delete ---------------------------------------------------
    removed = DRIVE_FILES.pop(1)
    counts = client.post(f"{R}/sync", cookies=A).json()
    check("hard delete count", counts["deleted"] == 1, json.dumps(counts))
    lst = client.get(R, cookies=A).json()
    check("hard delete applied", len(lst) == 1)
    DRIVE_FILES.append(removed)

    # -- upload --------------------------------------------------------------
    def upload(name="lunch.png", content_type="image/png", amount="10.5"):
        return client.post(
            f"{R}/upload",
            files={"file": (name, io.BytesIO(IMG_BYTES), content_type)},
            data={"receiptName": "Lunch", "receiptAmount": amount},
            cookies=A,
        )

    r = upload()
    check("upload 200", r.status_code == 200, r.text)
    up = r.json()
    check(
        "upload out shape",
        up["source"] == "local_upload"
        and up["googleDriveFileId"] == up["id"]
        and up["receiptAmount"] == 10.5,
        json.dumps(up)[:300],
    )
    storage_path = db.receipts.find_one({"_id": ObjectId(up["id"])})["storagePath"]
    check("storage path layout", storage_path.startswith(f"{team['id']}/"), storage_path)
    check("supabase object stored", storage_path in FAKE_FILES)

    # duplicate upload -> 409 with code
    r = upload(name="again.png")
    check("duplicate upload 409", r.status_code == 409, r.text)
    check(
        "duplicate code",
        isinstance(r.json()["detail"], dict)
        and r.json()["detail"]["code"] == "duplicate_receipt",
        r.text,
    )

    # bad type -> 415
    r = upload(name="evil.exe", content_type="application/x-msdownload")
    check("upload 415", r.status_code == 415, r.text)
    # negative amount -> 422
    r = upload(amount="-1")
    check("upload 422", r.status_code == 422, r.text)

    # duplicate-check (pre-upload)
    r = client.post(
        f"{R}/duplicate-check",
        files={"file": ("x.png", io.BytesIO(IMG_BYTES), "image/png")},
        cookies=A,
    )
    check("duplicate-check 409", r.status_code == 409 and r.json()["detail"]["code"] == "duplicate_receipt", r.text)
    r = client.post(
        f"{R}/duplicate-check",
        files={"file": ("y.png", io.BytesIO(b"different"), "image/png")},
        cookies=A,
    )
    check("duplicate-check clean", r.status_code == 200, r.text)

    # -- group ----------------------------------------------------------------
    local_id = up["id"]
    r = client.post(
        f"{R}/group", json={"ids": [local_id], "name": "My group"}, cookies=A
    )
    check("group 200", r.status_code == 200, r.text)
    lst = client.get(R, cookies=A).json()
    loc = next(x for x in lst if x["id"] == local_id)
    check(
        "group applied",
        loc["groupName"] == "My group" and loc["groupSource"] == "manual",
        json.dumps(loc)[:200],
    )
    # folder group must not override manual
    DRIVE_FILES[0]["groupName"] = "NewFolderName"
    client.post(f"{R}/sync", cookies=A)
    lst = client.get(R, cookies=A).json()
    loc = next(x for x in lst if x["id"] == local_id)
    check("manual group survives sync", loc["groupName"] == "My group")

    # -- amount lock (needs a reimbursement record) -----------------------------
    db.cashFlow.insert_one(
        {
            "type": "Reimbursement",
            "name": "Trip claim",
            "status": "Reimbursed",
            "teamInvolvedId": ObjectId(team["id"]),
            "receiptInvolved": {"receiptIds": [local_id]},
            "amount": 10.5,
        }
    )
    r = client.patch(f"{R}/{local_id}", json={"receiptAmount": 99}, cookies=A)
    check("amount lock 409", r.status_code == 409, r.text)
    check(
        "lock message",
        "reimbursed in record 'Trip claim'" in str(r.json()["detail"]),
        r.text,
    )
    # same amount allowed
    r = client.patch(f"{R}/{local_id}", json={"receiptAmount": 10.5}, cookies=A)
    check("same amount allowed", r.status_code == 200, r.text)
    # label stays editable
    r = client.patch(f"{R}/{local_id}", json={"label": "OK"}, cookies=A)
    check("label editable while locked", r.status_code == 200, r.text)

    # delete without confirm -> 409
    r = client.post(f"{R}/delete", json={"ids": [local_id]}, cookies=A)
    check("linked delete 409", r.status_code == 409, r.text)
    # confirmLinked
    r = client.post(
        f"{R}/delete", json={"ids": [local_id], "confirmLinked": True}, cookies=A
    )
    check("linked delete confirmed", r.status_code == 200 and r.json()["deleted"] == 1, r.text)
    check("supabase object removed", storage_path not in FAKE_FILES)

    # reimbursement link now missing but record kept
    check(
        "record kept",
        db.cashFlow.count_documents({"name": "Trip claim"}) == 1,
    )

    # -- delete guards -----------------------------------------------------------
    # drive receipt cannot be deleted
    r = client.post(f"{R}/delete", json={"ids": ["drive_file_1"]}, cookies=A)
    check("drive delete 400", r.status_code == 400, r.text)
    # unknown ids skipped (idempotent)
    r = client.post(f"{R}/delete", json={"ids": ["zzz"]}, cookies=A)
    check("unknown delete 200/0", r.status_code == 200 and r.json()["deleted"] == 0, r.text)

    # -- sync/stream ----------------------------------------------------------
    with client.stream("POST", f"{R}/sync/stream", cookies=A) as response:
        check("stream 200", response.status_code == 200)
        events = []
        for line in response.iter_lines():
            if line.startswith("event:"):
                events.append(line.split(":", 1)[1].strip())
    check("stream events", events == ["started", "done"], str(events))
    # GET on the stream route is 405
    check(
        "stream GET 405",
        client.get(f"{R}/sync/stream", cookies=A).status_code == 405,
    )

    # -- duplicate review -------------------------------------------------------
    # create two receipts with same hash
    client.post(
        f"{R}/upload",
        files={"file": ("d1.png", io.BytesIO(b"dupbytes"), "image/png")},
        data={"receiptName": "D1", "receiptAmount": "1"},
        cookies=A,
    )
    client.post(
        f"/api/google-drive/teams/{team['id']}/receipts/upload",
        files={"file": ("d2.png", io.BytesIO(b"other"), "image/png")},
        data={"receiptName": "D2", "receiptAmount": "2"},
        cookies=A,
    )
    # Drive file with same hash as D1
    DRIVE_FILES.append(
        {
            "id": "drive_dup",
            "name": "dup-drive.jpg",
            "mimeType": "image/jpeg",
            "size": "7",
            "modifiedTime": "2026-11-05T10:00:00Z",
            "createdTime": "2026-11-05T10:00:00Z",
            "md5Checksum": __import__("hashlib").md5(b"dupbytes").hexdigest(),
        }
    )
    client.post(f"{R}/sync", cookies=A)
    lst = client.get(R, cookies=A).json()
    dups = [x for x in lst if x["duplicate"] and x["duplicate"]["status"] == "pending"]
    check("pending duplicates detected", len(dups) == 2, json.dumps([x["receiptName"] for x in dups]))
    target = next(x for x in dups if x["source"] == "local_upload")
    r = client.post(
        f"{R}/{target['id']}/duplicate-review", json={"status": "confirmed"}, cookies=A
    )
    check("review 200", r.status_code == 200, r.text)
    check(
        "review applied",
        r.json()["duplicate"]["status"] == "confirmed"
        and r.json()["duplicate"]["excluded"] is True,
        r.text,
    )

    # -- thumbnail -----------------------------------------------------------
    r = client.get(f"{R}/drive_file_1/thumbnail", cookies=A)
    check("thumbnail 200", r.status_code == 200, r.text)
    check(
        "thumbnail bytes",
        r.content == b"drive-bytes-drive_file_1"
        and r.headers["content-type"].startswith("image/"),
        str(r.headers.get("content-type")),
    )
    r = client.get(f"{R}/zzz/thumbnail", cookies=A)
    check("thumbnail 404", r.status_code == 404)

# cleanup only this test's fixtures
db.organizations.delete_many({"ownerId": {"$in": [OWNER, OTHER]}})
db.user.delete_many({"userKey": {"$in": [OWNER, OTHER]}})
db.receipts.delete_many({"departmentID": {"$in": [ObjectId(team["id"]), ObjectId(team_b["id"])]}})
db.cashFlow.delete_many({"name": "Trip claim"})
drive_tokens._services.pop(OWNER, None)

print(f"\n{len(passed)} passed, {len(failed)} failed")
if failed:
    sys.exit(1)
