"""End-to-end check of the teams API (doc 04) against local MongoDB.

Seeds two owners and one org each, then walks create / rename /
duplicate / impact / delete, the 401/400/403/404/409 guards, the
confirmRecords gate and the cascade into receipts + cashFlow. Cleans
up its own fixtures.
"""

from bson import ObjectId
from fastapi.testclient import TestClient

from app.main import app
from scripts._auth_stub import install as install_auth_stub
from app.services.mongodb.mongodb_ops import MongoService

mongo = MongoService()
mongo.connect()
assert mongo.client is not None, "MongoDB is not available"

db = mongo.db
OWNERS = ["owner_a", "owner_b"]
for coll in ("organizations", "departments", "receipts", "cashFlow"):
    db[coll].delete_many({"orgId": {"$in": ["org_a", "org_b"]}})
db.user.delete_many({"userKey": {"$in": OWNERS}})
db.user.insert_many([{"userKey": k, "username": k} for k in OWNERS])

org_a = db.organizations.insert_one(
    {"orgName": "Teams Org A", "ownerId": "owner_a"}
).inserted_id
org_b = db.organizations.insert_one(
    {"orgName": "Teams Org B", "ownerId": "owner_b"}
).inserted_id

install_auth_stub(app)

with TestClient(app) as client:
    A = {"sb_access": "owner_a"}
    B = {"sb_access": "owner_b"}
    OA = str(org_a)
    OB = str(org_b)

    # unauthorized without a cookie
    assert client.get("/api/teams", params={"orgId": OA}, cookies={}).status_code == 401

    # no orgId -> empty list
    assert client.get("/api/teams", cookies=A).json() == []

    # invalid orgId -> 400
    assert client.get("/api/teams", params={"orgId": "nope"}, cookies=A).status_code == 400
    assert (
        client.post("/api/teams", json={"orgId": "nope", "name": "x"}, cookies=A).status_code
        == 400
    )

    # cross-owner list / create -> 403
    assert client.get("/api/teams", params={"orgId": OA}, cookies=B).status_code == 403
    assert (
        client.post("/api/teams", json={"orgId": OA, "name": "x"}, cookies=B).status_code
        == 403
    )

    # create with members, budget and folder
    r = client.post(
        "/api/teams",
        json={
            "orgId": OA,
            "ownerId": "ignored",
            "name": "  Logistics  ",
            "budget": 500,
            "members": [{"name": "Daniel Yong", "role": "Lead"}],
            "googleDriveFolderId": "fld_1",
        },
        cookies=A,
    )
    assert r.status_code == 201, r.text
    team1 = r.json()
    assert team1["name"] == "Logistics"
    assert team1["orgId"] == OA
    assert team1["orgName"] == "Teams Org A"
    assert team1["budget"] == 500 and team1["used"] == 0
    assert team1["members"] == [{"name": "Daniel Yong", "role": "Lead"}]
    assert team1["googleDriveFolderId"] == "fld_1"

    # blank name -> 400 (min_length may fire first, still 400)
    r = client.post("/api/teams", json={"orgId": OA, "name": "   "}, cookies=A)
    assert r.status_code == 400, r.text

    # exact duplicate -> 409
    assert (
        client.post("/api/teams", json={"orgId": OA, "name": "Logistics"}, cookies=A).status_code
        == 409
    )

    # same name in the other org is fine
    rb = client.post("/api/teams", json={"orgId": OB, "name": "Logistics"}, cookies=B)
    assert rb.status_code == 201, rb.text
    team_b = rb.json()

    # second team, no budget/folder -> defaults
    r2 = client.post("/api/teams", json={"orgId": OA, "name": "Events"}, cookies=A)
    team2 = r2.json()
    assert team2["budget"] == 0
    assert team2["googleDriveFolderId"] is None

    # list returns both teams for the org
    names = {t["name"] for t in client.get("/api/teams", params={"orgId": OA}, cookies=A).json()}
    assert names == {"Logistics", "Events"}, names

    # legacy string-orgId fallback: an org whose team docs store the ref
    # as a string (no ObjectId docs at all) is found via the retry path
    org_legacy = db.organizations.insert_one(
        {"orgName": "Legacy Org", "ownerId": "owner_a"}
    ).inserted_id
    db.departments.insert_one({"name": "Legacy", "orgId": str(org_legacy), "orgName": "Legacy Org"})
    names = {
        t["name"]
        for t in client.get("/api/teams", params={"orgId": str(org_legacy)}, cookies=A).json()
    }
    assert names == {"Legacy"}, names

    # invalid team id -> 400
    assert client.put("/api/teams/nope", json={"name": "x"}, cookies=A).status_code == 400
    assert (
        client.get("/api/teams/nope/delete-impact", cookies=A).status_code == 400
    )
    assert client.delete("/api/teams/nope", cookies=A).status_code == 400

    # unknown team -> 404
    missing = str(ObjectId())
    assert (
        client.put(f"/api/teams/{missing}", json={"name": "x"}, cookies=A).status_code
        == 404
    )

    # cross-owner team access -> 403
    assert (
        client.put(f"/api/teams/{team_b['id']}", json={"name": "x"}, cookies=A).status_code
        == 403
    )
    assert (
        client.delete(f"/api/teams/{team_b['id']}", cookies=A).status_code == 403
    )

    # orgId mismatch -> 403
    assert (
        client.put(
            f"/api/teams/{team1['id']}", json={"name": "x"}, params={"orgId": OB}, cookies=A
        ).status_code
        == 403
    )

    # rename
    r = client.put(f"/api/teams/{team1['id']}", json={"name": "Ops"}, cookies=A)
    assert r.status_code == 200 and r.json()["name"] == "Ops", r.text

    # rename onto an existing name -> 409 (server duplicate is exact-match;
    # "events" vs "Events" is allowed by design)
    assert (
        client.put(f"/api/teams/{team1['id']}", json={"name": "Events"}, cookies=A).status_code
        == 409
    )
    assert (
        client.put(f"/api/teams/{team1['id']}", json={"name": "events"}, cookies=A).status_code
        == 200
    )

    # empty name -> 400
    assert (
        client.put(f"/api/teams/{team1['id']}", json={"name": "  "}, cookies=A).status_code
        == 400
    )

    # negative budget -> 400
    assert (
        client.put(f"/api/teams/{team1['id']}", json={"budget": -1}, cookies=A).status_code
        == 400
    )

    # no fields -> 400
    assert client.put(f"/api/teams/{team1['id']}", json={}, cookies=A).status_code == 400

    # update budget + members + clear folder
    r = client.put(
        f"/api/teams/{team1['id']}",
        json={"budget": 250.5, "members": [], "googleDriveFolderId": ""},
        cookies=A,
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["budget"] == 250.5 and out["members"] == []
    assert out["googleDriveFolderId"] is None

    # seed receipts + reimbursement records for the impact/delete checks
    db.receipts.insert_many(
        [
            {"departmentID": ObjectId(team1["id"]), "storagePath": "a.jpg", "receiptAmount": 100},
            {"departmentID": team1["id"], "receiptAmount": 50, "duplicate": {"excluded": True}},
            # another team's receipt, untouched by the delete
            {"orgID": org_a, "receiptAmount": 999, "keeper": True},
        ]
    )
    db.cashFlow.insert_many(
        [
            {"teamInvolvedId": ObjectId(team1["id"]), "type": "Reimbursement", "status": "Reimbursed", "amount": 60.0},
            {"teamInvolvedId": team1["id"], "type": "Reimbursement", "status": "Pending", "amount": 40},
            {"orgId": org_a, "type": "Cash in", "amount": 500},
        ]
    )

    impact = client.get(f"/api/teams/{team1['id']}/delete-impact", cookies=A).json()
    assert impact == {
        "receipts": 2,
        "records": 2,
        "reimbursedRecords": 1,
        "reimbursedAmount": 60.0,
    }, impact

    # delete blocked without confirmRecords -> 409
    r = client.delete(f"/api/teams/{team1['id']}", cookies=A)
    assert r.status_code == 409, r.text
    assert "2 reimbursement record" in r.json()["detail"], r.text
    assert db.departments.count_documents({"_id": ObjectId(team1["id"])}) == 1

    # delete with confirmRecords cascades
    r = client.delete(
        f"/api/teams/{team1['id']}", params={"confirmRecords": "true"}, cookies=A
    )
    assert r.status_code == 204, r.text
    assert db.departments.count_documents({"_id": ObjectId(team1["id"])}) == 0
    assert db.receipts.count_documents({"departmentID": team1["id"]}) == 0
    assert db.cashFlow.count_documents({"teamInvolvedId": team1["id"]}) == 0
    # cash-in and the other receipt survive
    assert db.cashFlow.count_documents({"orgId": org_a, "type": "Cash in"}) == 1
    assert db.receipts.count_documents({"keeper": True}) == 1

    # 404 after delete
    assert (
        client.get(f"/api/teams/{team1['id']}/delete-impact", cookies=A).status_code
        == 404
    )

    # delete a team with no records needs no confirmRecords
    assert client.delete(f"/api/teams/{team2['id']}", cookies=A).status_code == 204

    # cleanup the fixtures
    db.organizations.delete_many({"ownerId": {"$in": OWNERS}})
    for coll, field in (("departments", "orgId"), ("receipts", "orgID"), ("cashFlow", "orgId")):
        db[coll].delete_many({field: {"$in": [org_a, org_b, org_legacy, OA, OB]}})
    db.receipts.delete_many({"departmentID": {"$in": [team1["id"], team2["id"], team_b["id"]]}})
    db.cashFlow.delete_many({"teamInvolvedId": {"$in": [team1["id"], team2["id"], team_b["id"]]}})
    db.user.delete_many({"userKey": {"$in": OWNERS}})

    print("ALL TEAMS FLOW TESTS PASSED")
