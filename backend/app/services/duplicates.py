"""Duplicate detection helpers (doc 06 §2.2, doc 08).

Index creation is best-effort: a standalone MongoDB (no replica set)
still runs, and a missing index only slows duplicate lookups down, it
never blocks requests.
"""

import logging

from app.routers.google_drive import _duplicate_pairs

logger = logging.getLogger(__name__)

RECEIPTS_COLLECTION = "receipts"

INDEX_ORG_CONTENT_HASH = "org_content_hash"
INDEX_UNIQ_LOCAL_CONTENT_HASH = "uniq_local_content_hash"


def ensure_indexes(mongo) -> None:
    """Create the duplicate-detection indexes (blocking, startup-only)."""
    if mongo is None or mongo.db is None:
        return
    receipts = mongo.db[RECEIPTS_COLLECTION]
    try:
        receipts.create_index(
            [("orgID", 1), ("contentHash", 1)],
            name=INDEX_ORG_CONTENT_HASH,
            sparse=True,
        )
    except Exception:
        logger.exception("Could not create %s", INDEX_ORG_CONTENT_HASH)
    try:
        receipts.create_index(
            [("orgID", 1), ("contentHash", 1)],
            name=INDEX_UNIQ_LOCAL_CONTENT_HASH,
            unique=True,
            partialFilterExpression={
                "createdFrom": "local_upload",
                "contentHash": {"$type": "string"},
            },
        )
    except Exception:
        logger.exception("Could not create %s", INDEX_UNIQ_LOCAL_CONTENT_HASH)


def annotate(docs: list[dict]) -> dict:
    """Duplicate state per receipt key over the org's receipt docs.

    Thin wrapper over the receipts-router pair computation (doc 08)
    returning `{receipt_key: {"status", "excluded"}}` for consumers
    that already hold the whole org's receipts (dashboard, snapshots).
    """
    pairs = _duplicate_pairs(docs)
    return {
        key: {"status": pair["status"], "excluded": pair["excluded"]}
        for key, pair in pairs.items()
    }

