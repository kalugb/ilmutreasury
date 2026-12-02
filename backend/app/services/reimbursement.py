"""Reimbursement-link helpers shared by receipts and (future) cash flow.

A receipt "key" is its identity string (Drive file id for Drive
receipts, the stringified Mongo `_id` for local uploads); the
reimbursement record stores those keys in
`receiptInvolved.receiptIds`.
"""

from app.routers.teams import CASHFLOW_COLLECTION, TYPE_REIMBURSEMENT


def receipt_key(doc: dict) -> str:
    return doc.get("googleDriveFileId") or str(doc["_id"])


async def receipt_links(mongo, keys: list[str]) -> dict[str, dict]:
    """Map receipt key -> the reimbursement record holding it.

    A receipt is in at most one record (enforced by index on the cash
    flow side); the returned link is `{id, name, status}`.
    """
    if not keys:
        return {}
    docs = await mongo.read_many(
        CASHFLOW_COLLECTION,
        {"type": TYPE_REIMBURSEMENT, "receiptInvolved.receiptIds": {"$in": keys}},
    )
    links: dict[str, dict] = {}
    for doc in docs:
        involved = doc.get("receiptInvolved") or {}
        for key in involved.get("receiptIds") or []:
            if key in keys:
                links[key] = {
                    "id": str(doc["_id"]),
                    "name": doc.get("name") or "",
                    "status": doc.get("status") or "Not reimbursed",
                }
    return links
