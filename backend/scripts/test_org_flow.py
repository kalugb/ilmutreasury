"""End-to-end check of the organization API against the local MongoDB.

Seeds two users, signs them in via in-process sessions, and walks the
create / rename / impact / delete lifecycle including the 401/403/409
guards and the cascade into departments, receipts, cashFlow and the
history DB.
"""

from datetime import datetime, timezone

from bson import ObjectId
from fastapi.testclient import TestClient

from app.main import app
from scripts._auth_stub import install as install_auth_stub
from app.services.mongodb.mongodb_ops import MongoService

mongo = MongoService()
mongo.connect()
assert mongo.client is not None, "MongoDB is not available"

db = mongo.db
# Only wipe this test's own fixtures; real user data (the default dev
# user's orgs) must survive test runs.
db.organizations.delete_many({"ownerId": {"$in": ["owner_a", "owner_b"]}})
db.user.delete_many({"userKey": {"$in": ["owner_a", "owner_b"]}})
db.user.insert_one({"userKey": "owner_a", "username": "a"})
db.user.insert_one({"userKey": "owner_b", "username": "b"})

install_auth_stub(app)

with TestClient(app) as client:
    A = {"sb_access": "owner_a"}
    B = {"sb_access": "owner_b"}

    # unauthorized without a cookie
    assert client.get("/api/organizations", cookies={}).status_code == 401

    a = client.get("/api/organizations", cookies=A)
    assert a.status_code == 404, a.text  # empty list is a 404

    # create
    r = client.post(
        "/api/organizations", json={"orgName": "Acme Inc.", "ownerId": "ignored"}, cookies=A
    )
    assert r.status_code == 201, r.text
    org = r.json()
    assert org["orgName"] == "Acme Inc." and org["ownerId"] == "owner_a"
    assert "createdAt" in org

    # blank name -> 400
    assert (
        client.post("/api/organizations", json={"orgName": "   ", "ownerId": "x"}, cookies=A).status_code
        == 400
    )
    # exact duplicate -> 409
    assert (
        client.post("/api/organizations", json={"orgName": "Acme Inc.", "ownerId": "x"}, cookies=A).status_code
        == 409
    )
    # other owner may use the same name
    rb = client.post("/api/organizations", json={"orgName": "Acme Inc.", "ownerId": "x"}, cookies=B)
    assert rb.status_code == 201, rb.text
    org_b = rb.json()

    # second org for A
    r2 = client.post("/api/organizations", json={"orgName": "Beta LLC", "ownerId": "x"}, cookies=A)
    org2 = r2.json()

    # list
    lst = client.get("/api/organizations", cookies=A).json()
    assert {o["orgName"] for o in lst} == {"Acme Inc.", "Beta LLC"}

    # invalid id -> 400
    assert client.get("/api/organizations/nope/delete-impact", cookies=A).status_code == 400
    assert client.put("/api/organizations/nope", json={"orgName": "x"}, cookies=A).status_code == 400

    # cross-owner access -> 403
    assert client.get(f"/api/organizations/{org_b['id']}/delete-impact", cookies=A).status_code == 403
    assert client.put(f"/api/organizations/{org_b['id']}", json={"orgName": "X"}, cookies=A).status_code == 403
    assert client.delete(f"/api/organizations/{org_b['id']}", cookies=A).status_code == 403

    # rename + duplicate checks
    oid = ObjectId(org["id"])
    db.departments.insert_many(
        [
            {"orgId": oid, "orgName": "Acme Inc.", "teamName": "Logistics"},
            {"orgId": org["id"], "orgName": "Acme Inc.", "teamName": "Events"},  # legacy string ref
        ]
    )
    team_ids = [d["_id"] for d in db.departments.find({"orgId": {"$in": [oid, org["id"]]}})]
    db.receipts.insert_many(
        [
            {"departmentID": team_ids[0], "storagePath": "a.jpg", "amount": 10},
            {"orgID": org["id"], "storagePath": "b.jpg", "amount": 20},
        ]
    )
    db.cashFlow.insert_many(
        [
            {"orgId": oid, "type": "Cash in", "amount": 500, "imageMetadata": {"storagePath": "ci.jpg"}},
            {"orgId": oid, "type": "Reimbursement", "status": "Reimbursed", "amount": 30.005},
            {"teamInvolvedId": team_ids[1], "type": "Reimbursement", "status": "Pending", "amount": 40},
        ]
    )
    mongo.history_db.snapshots.insert_one({"orgId": oid, "label": "s1"})
    mongo.history_db.AIHistory.insert_one({"orgId": str(oid), "kind": "scan"})

    # rename keeps denormalized team names in sync
    r = client.put(f"/api/organizations/{org['id']}", json={"orgName": "Acme Renamed"}, cookies=A)
    assert r.status_code == 200 and r.json()["orgName"] == "Acme Renamed", r.text
    assert db.departments.count_documents({"orgName": "Acme Renamed"}) == 2

    # rename onto an existing name -> 409
    assert (
        client.put(f"/api/organizations/{org['id']}", json={"orgName": "Beta LLC"}, cookies=A).status_code
        == 409
    )

    # impact
    impact = client.get(f"/api/organizations/{org['id']}/delete-impact", cookies=A).json()
    assert impact == {
        "teams": 2,
        "receipts": 2,
        "records": 2,
        "reimbursedRecords": 1,
        "reimbursedAmount": 30.0,
        "cashIns": 1,
        "snapshots": 1,
    }, impact

    # delete cascades
    r = client.delete(f"/api/organizations/{org['id']}", cookies=A)
    assert r.status_code == 204, r.text
    assert db.organizations.count_documents({"_id": oid}) == 0
    assert db.departments.count_documents({"orgId": {"$in": [oid, org["id"]]}}) == 0
    assert db.receipts.count_documents({"$or": [{"departmentID": {"$in": team_ids}}, {"orgID": org["id"]}]}) == 0
    assert db.cashFlow.count_documents({"orgId": oid}) == 0
    assert mongo.history_db.snapshots.count_documents({"orgId": oid}) == 0
    assert mongo.history_db.AIHistory.count_documents({"orgId": str(oid)}) == 0
    # other owner untouched
    assert db.organizations.count_documents({"_id": ObjectId(org_b["id"])}) == 1

    # B deletes theirs; A still has Beta LLC
    assert client.delete(f"/api/organizations/{org_b['id']}", cookies=B).status_code == 204
    assert client.get("/api/organizations", cookies=A).status_code == 200

    # 404 after delete
    assert client.get(f"/api/organizations/{org['id']}/delete-impact", cookies=A).status_code == 404

    # cleanup the fixtures
    db.organizations.delete_many({"ownerId": {"$in": ["owner_a", "owner_b"]}})
    db.user.delete_many({"userKey": {"$in": ["owner_a", "owner_b"]}})

    print("ALL ORGANIZATION FLOW TESTS PASSED")
