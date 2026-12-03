"""Organization overview endpoint (doc 05).

One read-only route, `GET /api/dashboard?orgId=...`, computing every
figure from real data in Python: totals, per-team budgets, attention
counts, cash summary, recent receipts and auto-generated notes. No
LLM, no cache, no pagination — the whole org is read on each call.

`build_overview` is a pure function (no DB) so its business rules can
be checked with `uv run python -m app.routers.dashboard`.
"""

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from app.routers.cashin import build_cashflow
from app.routers.google_drive import _to_out
from app.routers.teams import (
    CASHFLOW_COLLECTION,
    COLLECTION_NAME,
    INVALID_ORG_ID,
    NOT_AVAILABLE,
    RECEIPTS_COLLECTION,
    TYPE_CASH_IN,
    TYPE_REIMBURSEMENT,
    _verify_org_owner,
)
from app.services.duplicates import annotate as annotate_duplicates
from app.services.reimbursement import receipt_key, receipt_links
from app.services.users import current_owner_id

router = APIRouter(prefix="/api", tags=["dashboard"])

RECENT_RECEIPTS = 8
CASH_HISTORY = 5
MAX_NOTES = 4
NEAR_LIMIT = 0.9

ALL_IN_ORDER = "Everything is in order."


def _mongo(request: Request):
    mongo = request.app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=NOT_AVAILABLE
        )
    return mongo


def _parse_org_id(org_id: str) -> ObjectId:
    try:
        return ObjectId(org_id)
    except (InvalidId, TypeError):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_ORG_ID
        )


def _money(n) -> str:
    """Sign + RM + thousands separators + 2 decimals (notes text only)."""
    value = float(n or 0)
    sign = "-" if value < 0 else ""
    return f"{sign}RM{abs(value):,.2f}"


def build_overview(teams: list[dict], receipts: list[dict], dupes: dict, links: dict, cash: dict) -> dict:
    """Pure summary of an org (doc 05 §4); no DB access.

    Inputs:
    - teams: [{id, name, budget}]
    - receipts: [{id, teamId, name, label, amount, date, source}]
    - dupes: {receipt key: {"status", "excluded"}} (duplicates.annotate)
    - links: {receipt key: {"id", "name", "status"}} (receipt_links)
    - cash: the build_cashflow result
    """
    by_id = {
        t["id"]: {
            "id": t["id"],
            "name": t.get("name") or "Unnamed team",
            "budget": float(t.get("budget") or 0),
            "spent": 0.0,
            "receiptCount": 0,
        }
        for t in teams
    }
    attention = {"missingAmount": 0, "duplicateReview": 0, "notReimbursed": 0}
    rows = []
    for r in receipts:
        dupe = dupes.get(r["id"]) or {}
        excluded = bool(dupe.get("excluded"))
        reimbursed = (links.get(r["id"]) or {}).get("status") == "Reimbursed"
        amount = float(r.get("amount") or 0)
        unset = r.get("source") != "local_upload" and not amount and not excluded
        team = by_id.get(r.get("teamId") or "")
        if team is not None:
            team["receiptCount"] += 1
            if not excluded:
                team["spent"] += amount
        if unset:
            attention["missingAmount"] += 1
        if dupe.get("status") == "pending":
            attention["duplicateReview"] += 1
        if not excluded and not reimbursed:
            attention["notReimbursed"] += 1
        rows.append(
            {
                "id": r["id"],
                "teamId": r.get("teamId") or "",
                "teamName": (team or {}).get("name", ""),
                "name": r.get("name") or "",
                "label": r.get("label"),
                "amount": amount,
                "date": r.get("date") or "",
                "source": r.get("source") or "",
                "unset": unset,
                "duplicate": dupe.get("status"),
                "reimbursed": reimbursed,
            }
        )
    recent = sorted(rows, key=lambda row: (row["date"], row["id"]), reverse=True)
    recent = recent[:RECENT_RECEIPTS]

    team_list = []
    for team in by_id.values():
        team["spent"] = round(team["spent"], 2)
        team["remaining"] = round(team["budget"] - team["spent"], 2)
        team_list.append(team)
    team_list.sort(
        key=lambda t: (
            t["spent"] / t["budget"]
            if t["budget"]
            else (1 if t["spent"] > 0 else 0)
        ),
        reverse=True,
    )

    totals = {
        "budget": round(sum(t["budget"] for t in team_list), 2),
        "spent": round(sum(t["spent"] for t in team_list), 2),
        "remaining": round(
            sum(t["budget"] for t in team_list) - sum(t["spent"] for t in team_list),
            2,
        ),
        "receiptCount": len(receipts),
    }

    notes: list[str] = []
    for team in team_list:
        usage = (
            team["spent"] / team["budget"] if team["budget"] else 0.0
        )
        if team["remaining"] < 0:
            notes.append(
                f"{team['name']} is over budget by {_money(-team['remaining'])}."
            )
        elif team["budget"] and usage >= NEAR_LIMIT:
            notes.append(
                f"{team['name']} has used {usage:.0%} of its budget "
                f"({_money(team['remaining'])} left)."
            )
    if cash.get("balance", 0) < 0:
        notes.append(
            f"Cash balance is negative: {_money(cash['balance'])}. "
            "Reimbursements are above cash in."
        )
    if attention["missingAmount"]:
        notes.append(
            f"{attention['missingAmount']} receipt(s) has/have no amount yet."
        )
    if attention["duplicateReview"]:
        notes.append(
            f"{attention['duplicateReview']} receipt(s) needs/need duplicate review."
        )
    notes = notes[:MAX_NOTES] or [ALL_IN_ORDER]

    return {
        "totals": totals,
        "teams": team_list,
        "attention": attention,
        "cash": cash,
        "recentReceipts": recent,
        "notes": notes,
    }


@router.get("/dashboard")
async def get_dashboard(
    request: Request,
    org_id: str = Query(..., alias="orgId"),
    owner_id: str = Depends(current_owner_id),
):
    mongo = _mongo(request)
    org_oid = _parse_org_id(org_id)
    await _verify_org_owner(mongo, org_oid, owner_id)

    # shortcut: whole-org read in Python, no cache, no pagination.
    org_filter = {"orgId": {"$in": [org_oid, str(org_oid)]}}
    team_docs = await mongo.read_many(COLLECTION_NAME, org_filter)
    receipt_docs = await mongo.read_many(
        RECEIPTS_COLLECTION, {"orgID": {"$in": [org_oid, str(org_oid)]}}
    )
    records = await mongo.read_many(CASHFLOW_COLLECTION, org_filter)
    cash_ins = [d for d in records if d.get("type") == TYPE_CASH_IN]
    reimbursements = [d for d in records if d.get("type") == TYPE_REIMBURSEMENT]

    dupes = annotate_duplicates(receipt_docs)
    links = await receipt_links(mongo, [receipt_key(d) for d in receipt_docs])
    cash = build_cashflow(cash_ins, reimbursements, CASH_HISTORY, 0)

    teams = [
        {
            "id": str(d["_id"]),
            "name": d.get("name") or d.get("team_name") or "",
            "budget": d.get("budget") or 0,
        }
        for d in team_docs
    ]
    receipts = []
    for doc in receipt_docs:
        out = _to_out(str(doc.get("departmentID") or ""), doc)
        out.pop("_doc", None)
        receipts.append(
            {
                "id": out["googleDriveFileId"],
                "teamId": str(doc.get("departmentID") or "") or "",
                "name": out["receiptName"],
                "label": out["label"],
                "amount": out["receiptAmount"],
                "date": out["date"],
                "source": out["source"],
            }
        )
    return build_overview(teams, receipts, dupes, links, cash)


if __name__ == "__main__":
    # Self-check for the pure function (no DB needed).
    teams = [
        {"id": "t1", "name": "Engineering", "budget": 100.0},
        {"id": "t2", "name": "Marketing", "budget": 50.0},
        {"id": "t3", "name": "", "budget": 0},
    ]
    receipts = [
        # counted spend, reimbursed
        {"id": "r1", "teamId": "t1", "name": "Laptop", "label": None,
         "amount": 95.0, "date": "2026-12-01", "source": "google_drive"},
        # unset amount (no amount, not local)
        {"id": "r2", "teamId": "t1", "name": "Taxi", "label": "taxi",
         "amount": 0, "date": "2026-12-02", "source": "google_drive"},
        # confirmed duplicate: excluded from spend, still counted
        {"id": "r3", "teamId": "t2", "name": "Duplicate", "label": None,
         "amount": 10.0, "date": "2026-11-30", "source": "google_drive"},
        # team deleted: listed with empty team name, no spend
        {"id": "r4", "teamId": "gone", "name": "Old", "label": None,
         "amount": 7.0, "date": "2026-11-29", "source": "local_upload"},
    ]
    dupes = {"r3": {"status": "confirmed", "excluded": True}}
    links = {"r1": {"id": "c1", "name": "Cash run", "status": "Reimbursed"}}
    cash = build_cashflow(
        [{"_id": "c1", "name": "Cash in", "amount": 100.0, "source": "bank",
          "datetime": None}],
        [{"_id": "c2", "name": "Refund", "amount": 150.0, "teamInvolved": "t1",
          "datetime": None}],
        CASH_HISTORY,
        0,
    )
    out = build_overview(teams, receipts, dupes, links, cash)

    assert out["totals"] == {
        "budget": 150.0, "spent": 95.0, "remaining": 55.0, "receiptCount": 4
    }, out["totals"]
    t1, t2 = out["teams"][0], out["teams"][1]
    assert t1["id"] == "t1" and t1["spent"] == 95.0 and t1["receiptCount"] == 2
    assert t2["id"] == "t2" and t2["spent"] == 0.0 and t2["receiptCount"] == 1
    assert out["attention"] == {
        "missingAmount": 1, "duplicateReview": 0, "notReimbursed": 2
    }, out["attention"]
    assert out["cash"]["balance"] == -50.0
    assert [r["id"] for r in out["recentReceipts"]] == ["r2", "r1", "r3", "r4"]
    row = out["recentReceipts"][1]
    assert row["id"] == "r1" and row["teamName"] == "Engineering" and row["reimbursed"] is True
    assert out["recentReceipts"][3]["teamName"] == ""
    assert out["recentReceipts"][2]["duplicate"] == "confirmed"
    assert out["notes"] == [
        "Engineering has used 95% of its budget (RM5.00 left).",
        "Cash balance is negative: -RM50.00. Reimbursements are above cash in.",
        "1 receipt(s) has/have no amount yet.",
    ], out["notes"]

    # Over-budget wording + usage sort (no budget, spend > 0 first).
    out2 = build_overview(
        [{"id": "t1", "name": "A", "budget": 10.0}, {"id": "t2", "name": "B", "budget": 0}],
        [{"id": "r1", "teamId": "t1", "amount": 25.0, "date": "", "source": "google_drive", "name": "x", "label": None},
         {"id": "r2", "teamId": "t2", "amount": 5.0, "date": "", "source": "google_drive", "name": "y", "label": None}],
        {},
        {},
        {"balance": 1.0, "totalCashIn": 1.0, "totalReimbursement": 0.0, "history": []},
    )
    assert out2["teams"][0]["id"] == "t1"  # ratio 2.5 beats t2's fallback 1
    assert out2["teams"][0]["remaining"] == -15.0
    assert out2["notes"][0] == "A is over budget by RM15.00."

    empty = build_overview([], [], {}, {}, {"balance": 0, "history": []})
    assert empty["notes"] == ["Everything is in order."]

    assert _money(0) == "RM0.00"
    assert _money(-1234.5) == "-RM1,234.50"
    print("dashboard build_overview self-check OK")
