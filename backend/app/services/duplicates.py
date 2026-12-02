"""Duplicate detection helpers (doc 06 §2.2, doc 08).

Index creation is best-effort: a standalone MongoDB (no replica set)
still runs, and a missing index only slows duplicate lookups down, it
never blocks requests.
"""

import logging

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
