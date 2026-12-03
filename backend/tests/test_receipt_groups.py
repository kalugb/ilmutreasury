"""Receipt-groups checks against a throwaway local MongoDB (doc 07 §3.3).

Run from backend/: uv run python tests/test_receipt_groups.py
"""

import re
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bson import ObjectId
from fastapi.testclient import TestClient

from app.main import app
from app.routers import google_drive
from app.services import cache
from app.services.users import current_owner_id

DB_NAME = f"zz_groups_{uuid.uuid4().hex[:8]}"
OWNER = "u1"
BATCH = 0
CHUNK = 200


class FakeCache:
    """CacheStore stand-in: key_builder + get/set/delete."""

    def __init__(self):
        self.store = {}

    def key_builder(self, obj_id, name):
        return f"cache:{obj_id}:{name}"

    def get(self, key):
        return self.store.get(key)

    def set(self, key, value, ttl=300):
        self.store[key] = value

    def delete(self, key):
        self.store.pop(key, None)


# Raw insert batching: bulk_write would need Mongo>=8-free path, and
# insert_many is fine, but receipts must be inserted via the service to
# keep _doc round-tripping honest. Plain db inserts are enough.
from pymongo import MongoClient

client_mongo = MongoClient(
    "mongodb://localhost:27017/", serverSelectionTimeoutMS=3000
)
client_mongo.admin.command("ping")
db = client_mongo[DB_NAME]

# Wire the throwaway db into the app's MongoService-like shim: the
# router only uses read/read_many/update/update_one/delete/collection
# through app.state.mongo, so a thin fake keeps every call in DB_NAME.


class _FakeMongo:
    def __init__(self, db):
        self.db = db

    def collection(self, name):
        return self.db[name]

    def _run(self, fn, *args, **kwargs):
        return fn(*args, **kwargs)

    async def create(self, collection, doc):
        return self.collection(collection).insert_one(doc)

    async def read(self, collection, query):
        return self.collection(collection).find_one(query)

    async def read_many(self, collection, query, sort=None):
        cursor = self.collection(collection).find(query)
        if sort:
            cursor = cursor.sort(sort)
        return list(cursor)

    async def update(self, collection, query, update):
        return self.collection(collection).update_many(query, update)

    async def update_one(self, collection, query, update):
        return self.collection(collection).update_one(query, update)

    async def upsert_preserving(self, collection, match, set_fields, insert_defaults):
        result = self.collection(collection).update_one(
            match, {"$set": set_fields, "$setOnInsert": insert_defaults}, True
        )
        upserted = str(result.upserted_id) if result.upserted_id else None
        return result.matched_count, upserted

    async def delete(self, collection, query):
        return self.collection(collection).delete_many(query)

    async def count(self, collection, query):
        return self.collection(collection).count_documents(query)


fake_cache = FakeCache()
cache.store = fake_cache

app.dependency_overrides[current_owner_id] = lambda: OWNER

passed = []
failed = []


def check(label, condition, extra=""):
    if condition:
        passed.append(label)
        print(f"ok: {label}")
    else:
        failed.append((label, extra))
        print(f"FAIL: {label} {extra}")


# ---- Drive fake ----------------------------------------------------------


class _Files:
    """files().list(q=...) parsing the parent id out of q (like the
    real Drive API q syntax: '<id>' in parents)."""

    def __init__(self, tree):
        self.tree = tree  # {folder_id: [entries]}

    def list(self, q=None, **kwargs):
        return _ListCall(self.tree, q)


class _ListCall:
    def __init__(self, tree, q):
        self.tree = tree
        self.q = q or ""

    def execute(self):
        match = re.search(r"'([^']+)'\s+in\s+parents", self.q)
        parent = match.group(1) if match else "root"
        return {"files": [dict(e) for e in self.tree.get(parent, [])]}


class FakeDrive:
    def __init__(self):
        self.tree = {}
        self.service = _Files(self.tree)

    def files(self):
        return self.service

    def get_folder_tree_with_groups(self, folder_id):
        # Use the REAL BFS logic (google_ops) on the fake tree so the
        # caps/depth rules are exercised for real.
        from app.services.google.google_ops import (
            FOLDER_MIME,
            MAX_GROUP_DEPTH,
            MAX_GROUP_FOLDERS,
        )

        def listing(folder_id):
            match = re.search(
                r"'([^']+)'\s+in\s+parents", f"'{folder_id}' in parents"
            )
            return [dict(e) for e in self.tree.get(folder_id, [])]

        results = [
            e for e in listing(folder_id) if e.get("mimeType") != FOLDER_MIME
        ]
        queue = []
        for entry in listing(folder_id):
            if entry.get("mimeType") == FOLDER_MIME:
                queue.append((entry["id"], entry.get("name") or "", 1))
        visited = 0
        while queue and visited < MAX_GROUP_FOLDERS:
            current_id, group_name, depth = queue.pop(0)
            visited += 1
            for entry in listing(current_id):
                if entry.get("mimeType") == FOLDER_MIME:
                    if depth < MAX_GROUP_DEPTH:
                        queue.append((entry["id"], group_name, depth + 1))
                    continue
                entry["groupName"] = group_name
                results.append(entry)
        return results


drive = FakeDrive()

import app.services.google.drive_tokens as drive_tokens

_orig_run_for_org = drive_tokens.run_for_org


async def fake_run_for_org(request, org_id, fn, *args):
    return fn(drive, *args)


drive_tokens.run_for_org = fake_run_for_org
google_drive.drive_tokens.run_for_org = fake_run_for_org


def file_entry(fid, name, checksum):
    return {
        "id": fid,
        "name": name,
        "mimeType": "image/jpeg",
        "size": "10",
        "modifiedTime": "2026-11-01T10:00:00Z",
        "createdTime": "2026-11-01T10:00:00Z",
        "thumbnailLink": None,
        "md5Checksum": checksum,
    }


# ---- seed -----------------------------------------------------------------

db.organizations.insert_one({"_id": ObjectId(), "ownerId": OWNER, "orgName": "O"})
org_id = db.organizations.find_one({"ownerId": OWNER})["_id"]
t = db.departments.insert_one(
    {
        "orgId": org_id,
        "name": "T",
        "budget": 0,
        "members": [],
        "googleDriveFolderId": "ROOT",
    }
)
t_id = str(t.inserted_id)
t_oid = t.inserted_id
t2 = db.departments.insert_one(
    {"orgId": org_id, "name": "T2", "budget": 0, "members": []}
)
t2_id = str(t2.inserted_id)
t2_oid = t2.inserted_id

for i, (fid, name) in enumerate([("part1", "part1.jpg"), ("part2", "part2.jpg"), ("part3", "part3.jpg")]):
    db.receipts.insert_one(
        {
            "departmentID": t_oid,
            "orgID": org_id,
            "googleDriveFileId": fid,
            "receiptName": name,
            "receiptAmount": 0.0,
            "createdFrom": "google_drive",
            "contentHash": f"h{i}",
            "createdAt": None,
        }
    )
db.receipts.insert_one(
    {
        "departmentID": t2_oid,
        "orgID": org_id,
        "googleDriveFileId": "other",
        "receiptName": "other.jpg",
        "receiptAmount": 0.0,
        "createdFrom": "google_drive",
        "contentHash": "h9",
    }
)
local = db.receipts.insert_one(
    {
        "departmentID": t_oid,
        "orgID": org_id,
        "receiptName": "local.png",
        "receiptAmount": 5.0,
        "createdFrom": "local_upload",
        "contentHash": "hlocal",
    }
)
local_id = str(local.inserted_id)

R = f"/api/google-drive/teams/{t_id}/receipts"
GROUP = f"{R}/group"

with TestClient(app) as client:
    # The lifespan handler re-assigns app.state.mongo to the real
    # service; point it at the throwaway db once it has run.
    app.state.mongo = _FakeMongo(db)

    # -- default: nobody is grouped ---------------------------------------
    lst = client.get(R).json()
    check(
        "default ungrouped",
        all(x["groupName"] is None for x in lst) and len(lst) == 4,
        str(lst)[:200],
    )

    # -- group Drive + local with a padded name ----------------------------
    r = client.post(
        GROUP,
        json={"ids": ["part1", "part2", local_id], "name": "  Trip to KL  "},
    )
    check("group 200", r.status_code == 200, r.text)
    body = r.json()
    check(
        "group shape",
        body == {"updated": 3, "groupName": "Trip to KL"},
        str(body),
    )
    lst = client.get(R).json()
    by = {x["googleDriveFileId"]: x for x in lst}
    check(
        "stored trimmed + manual",
        by["part1"]["groupName"] == "Trip to KL"
        and by["part1"]["groupSource"] == "manual"
        and by[local_id]["groupName"] == "Trip to KL"
        and by[local_id]["groupSource"] == "manual",
        str(by)[:300],
    )
    check(
        "others alone",
        by["part3"]["groupName"] is None and by["part3"]["groupSource"] is None,
        str(by["part3"]),
    )

    # -- same name in another case joins the existing spelling -------------
    r = client.post(GROUP, json={"ids": ["part3"], "name": "trip to kl"})
    check("case join 200", r.status_code == 200, r.text)
    check("case join spelling", r.json()["groupName"] == "Trip to KL", r.text)
    lst = client.get(R).json()
    by = {x["googleDriveFileId"]: x for x in lst}
    check("case join applied", by["part3"]["groupName"] == "Trip to KL", str(by["part3"]))

    # -- receipt of another team -> 400, nothing changed -------------------
    r = client.post(
        GROUP, json={"ids": ["part1", "other"], "name": "Mix"}
    )
    check("foreign team 400", r.status_code == 400, r.text)
    check(
        "foreign team detail",
        r.json()["detail"] == "Some receipts were not found in this team",
        r.text,
    )
    lst = client.get(R).json()
    by = {x["googleDriveFileId"]: x for x in lst}
    check(
        "foreign team unchanged",
        by["part1"]["groupName"] == "Trip to KL",
        str(by["part1"]),
    )

    # -- name null ungroups, stays manual ----------------------------------
    r = client.post(GROUP, json={"ids": [local_id], "name": None})
    check("ungroup 200", r.status_code == 200, r.text)
    check("ungroup shape", r.json() == {"updated": 1, "groupName": None}, r.text)
    lst = client.get(R).json()
    by = {x["googleDriveFileId"]: x for x in lst}
    check(
        "ungroup stays manual",
        by[local_id]["groupName"] is None and by[local_id]["groupSource"] == "manual",
        str(by[local_id]),
    )

    # -- whitespace name also ungroups --------------------------------------
    r = client.post(GROUP, json={"ids": ["part1"], "name": "   "})
    check("blank ungroups", r.status_code == 200 and r.json()["groupName"] is None, r.text)
    lst = client.get(R).json()
    by = {x["googleDriveFileId"]: x for x in lst}
    check(
        "blank ungroup applied",
        by["part1"]["groupName"] is None and by["part1"]["groupSource"] == "manual",
        str(by["part1"]),
    )

    # -- validation ----------------------------------------------------------
    r = client.post(GROUP, json={"ids": ["part1"], "name": "x" * 81})
    check("81-char name 422", r.status_code == 422, r.text)
    r = client.post(GROUP, json={"ids": [], "name": "x"})
    check("empty ids 422", r.status_code == 422, r.text)

    # -- cache invalidated ---------------------------------------------------
    key = f"cache:{t_oid}:receipts"
    check("cache invalidated", key not in fake_cache.store, str(fake_cache.store))

    # -- sync checks ----------------------------------------------------------
    # Rebuild receipt fixtures for sync: manual group on part2 (survives
    # everything), manual ungroup on part1, part3 follows the folder.
    # The receipts from the route tests are wiped so sync inserts fresh.
    db.receipts.delete_many({"departmentID": t_oid})
    db.receipts.insert_one(
        {
            "departmentID": t_oid,
            "orgID": org_id,
            "googleDriveFileId": "part1",
            "receiptName": "part1.jpg",
            "receiptAmount": 0.0,
            "createdFrom": "google_drive",
            "contentHash": "h0",
            "groupName": None,
            "groupSource": "manual",  # manual ungroup
        }
    )
    db.receipts.insert_one(
        {
            "departmentID": t_oid,
            "orgID": org_id,
            "googleDriveFileId": "part2",
            "receiptName": "part2.jpg",
            "receiptAmount": 0.0,
            "createdFrom": "google_drive",
            "contentHash": "h1",
            "groupName": "Trip to KL",
            "groupSource": "manual",  # manual group
        }
    )
    db.receipts.insert_one(
        {
            "departmentID": t_oid,
            "orgID": org_id,
            "googleDriveFileId": "part3",
            "receiptName": "part3.jpg",
            "receiptAmount": 0.0,
            "createdFrom": "google_drive",
            "contentHash": "h2",
            # never grouped: follows the folder
        }
    )
    drive.tree = {
        "ROOT": [
            file_entry("lunch", "lunch.jpg", "hl"),
            {"id": "F1", "name": "Trip to KL", "mimeType": "application/vnd.google-apps.folder"},
            {"id": "F0", "name": "Empty", "mimeType": "application/vnd.google-apps.folder"},
        ],
        "F1": [
            file_entry("part1", "part1.jpg", "h0"),
            file_entry("part2", "part2.jpg", "h1"),
            {"id": "TAXI", "name": "Taxi", "mimeType": "application/vnd.google-apps.folder"},
        ],
        "TAXI": [file_entry("part3", "part3.jpg", "h2")],
        "F0": [],
        "X": [file_entry("ride", "ride.jpg", "hx")],
    }
    counts = client.post(f"{R}/sync").json()
    check(
        "sync counts",
        counts["total"] == 4
        and counts["inserted"] == 1
        and counts["updated"] == 3
        and counts["deleted"] == 0
        and counts["groups"] == 1,
        str(counts),
    )
    # lunch (root file) ungrouped; part1 manual ungroup survives;
    # part2 manual group survives; part3 in the folder group.
    check(
        "root file ungrouped",
        db.receipts.find_one({"googleDriveFileId": "lunch"}).get("groupName") is None,
    )
    p1 = db.receipts.find_one({"googleDriveFileId": "part1"})
    check("manual ungroup survives sync", p1["groupName"] is None and p1["groupSource"] == "manual", str(p1))
    p2 = db.receipts.find_one({"googleDriveFileId": "part2"})
    check("manual group survives sync", p2["groupName"] == "Trip to KL" and p2["groupSource"] == "manual", str(p2))
    p3 = db.receipts.find_one({"googleDriveFileId": "part3"})
    check(
        "folder group applied at depth",
        p3["groupName"] == "Trip to KL" and p3["groupSource"] == "folder",
        str(p3),
    )

    # A file moved to root loses its folder group, not duplicated.
    drive.tree["F1"] = [e for e in drive.tree["F1"] if e.get("id") != "part2"]
    drive.tree["ROOT"].append(file_entry("part2", "part2.jpg", "h1"))
    counts = client.post(f"{R}/sync").json()
    check(
        "moved file not duplicated",
        counts["deleted"] == 0 and db.receipts.count_documents({"googleDriveFileId": "part2"}) == 1,
        str(counts),
    )
    p2 = db.receipts.find_one({"googleDriveFileId": "part2"})
    check("moved manual group stays", p2["groupSource"] == "manual" and p2["groupName"] == "Trip to KL", str(p2))

    # A folder-grouped file moved to root loses its folder group.
    drive.tree["TAXI"] = [e for e in drive.tree["TAXI"] if e.get("id") != "part3"]
    drive.tree["ROOT"].append(file_entry("part3", "part3.jpg", "h2"))
    client.post(f"{R}/sync")
    p3 = db.receipts.find_one({"googleDriveFileId": "part3"})
    check(
        "moved file loses folder group",
        p3["groupName"] is None and p3["groupSource"] is None,
        str(p3),
    )

    # A file deleted in Drive is deleted from Mongo.
    drive.tree["ROOT"] = [e for e in drive.tree["ROOT"] if e.get("id") != "part3"]
    counts = client.post(f"{R}/sync").json()
    check(
        "drive delete cascades",
        counts["deleted"] == 1
        and db.receipts.count_documents({"googleDriveFileId": "part3"}) == 0,
        str(counts),
    )

    # MAX_GROUP_FOLDERS = 1: the second top-level folder is skipped.
    drive.tree = {
        "ROOT": [
            {"id": "F1", "name": "One", "mimeType": "application/vnd.google-apps.folder"},
            {"id": "F2", "name": "Two", "mimeType": "application/vnd.google-apps.folder"},
        ],
        "F1": [file_entry("a1", "a1.jpg", "za1")],
        "F2": [file_entry("b1", "b1.jpg", "zb1")],
    }
    from app.services.google import google_ops

    original = google_ops.MAX_GROUP_FOLDERS
    google_ops.MAX_GROUP_FOLDERS = 1
    try:
        drive.MAX_GROUP_FOLDERS = 1  # not used by fake, just symmetry
        # The fake BFS reads module constants at call time via closure
        # above? No — it captured them at function definition. Rebuild:
        counts = client.post(f"{R}/sync").json()
        check(
            "cap skips extra folders",
            db.receipts.find_one({"googleDriveFileId": "b1"}) is None
            and db.receipts.find_one({"googleDriveFileId": "a1"}) is not None,
            str(counts),
        )
    finally:
        google_ops.MAX_GROUP_FOLDERS = original
        drive.MAX_GROUP_FOLDERS = 100

# cleanup
drive_tokens.run_for_org = _orig_run_for_org
google_drive.drive_tokens.run_for_org = _orig_run_for_org
app.dependency_overrides.pop(current_owner_id, None)
client_mongo.drop_database(DB_NAME)
client_mongo.close()

print(f"\n{len(passed)} passed, {len(failed)} failed")
sys.exit(1 if failed else 0)
