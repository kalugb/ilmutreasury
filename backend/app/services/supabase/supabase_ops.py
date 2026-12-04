"""Supabase storage operations used by organization cascade deletes."""

import asyncio
import logging

from app.config import SUPABASE_SERVICE_KEY, SUPABASE_URL

logger = logging.getLogger(__name__)

RECEIPTS_BUCKET = "receipts"
CASH_IN_BUCKET = "cashInImage"
EXPORTS_BUCKET = "agentExports"

_client = None


def _get_client():
    global _client
    if _client is not None:
        return _client
    if not SUPABASE_URL or not SUPABASE_SERVICE_KEY:
        return None
    try:
        from supabase import create_client

        _client = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)
    except Exception:
        logger.exception("Could not create the Supabase client")
        _client = None
    return _client


def _delete_sync(bucket: str, path: str) -> bool:
    client = _get_client()
    if client is None:
        logger.warning("Supabase is not configured; skipping delete of %s", path)
        return False
    try:
        client.storage.from_(bucket).remove(path)
        return True
    except Exception:
        logger.exception("Failed to delete %s from bucket %s", path, bucket)
        return False


def _upload_sync(bucket: str, path: str, data: bytes, content_type: str) -> None:
    client = _get_client()
    if client is None:
        raise RuntimeError("Supabase is not configured")
    client.storage.from_(bucket).upload(
        path, data, {"content-type": content_type, "upsert": "true"}
    )


def _download_sync(bucket: str, path: str) -> bytes:
    client = _get_client()
    if client is None:
        raise RuntimeError("Supabase is not configured")
    response = client.storage.from_(bucket).download(path)
    return bytes(response)


async def upload_receipt(
    storage_path: str, data: bytes, content_type: str
) -> None:
    await asyncio.get_running_loop().run_in_executor(
        None, _upload_sync, RECEIPTS_BUCKET, storage_path, data, content_type
    )


async def download_receipt(storage_path: str) -> bytes:
    return await asyncio.get_running_loop().run_in_executor(
        None, _download_sync, RECEIPTS_BUCKET, storage_path
    )


async def delete_receipt(storage_path: str) -> bool:
    return await asyncio.get_running_loop().run_in_executor(
        None, _delete_sync, RECEIPTS_BUCKET, storage_path
    )


async def delete_cashin_image(storage_path: str) -> bool:
    return await asyncio.get_running_loop().run_in_executor(
        None, _delete_sync, CASH_IN_BUCKET, storage_path
    )


async def upload_cashin_image(
    storage_path: str, data: bytes, content_type: str
) -> None:
    await asyncio.get_running_loop().run_in_executor(
        None, _upload_sync, CASH_IN_BUCKET, storage_path, data, content_type
    )


async def download_cashin_image(storage_path: str) -> bytes:
    return await asyncio.get_running_loop().run_in_executor(
        None, _download_sync, CASH_IN_BUCKET, storage_path
    )


async def upload_export(
    storage_path: str, data: bytes, content_type: str
) -> None:
    await asyncio.get_running_loop().run_in_executor(
        None, _upload_sync, EXPORTS_BUCKET, storage_path, data, content_type
    )


async def download_export(storage_path: str) -> bytes:
    return await asyncio.get_running_loop().run_in_executor(
        None, _download_sync, EXPORTS_BUCKET, storage_path
    )


async def delete_exports(storage_paths: list[str]) -> bool:
    if not storage_paths:
        return True
    return await asyncio.get_running_loop().run_in_executor(
        None, _delete_many_sync, EXPORTS_BUCKET, storage_paths
    )


def _delete_many_sync(bucket: str, paths: list[str]) -> bool:
    client = _get_client()
    if client is None:
        logger.warning("Supabase is not configured; skipping delete of %s", paths)
        return False
    ok = True
    for path in paths:
        if not _delete_sync(bucket, path):
            ok = False
    return ok


def ensure_exports_bucket() -> bool:
    """Create the private agentExports bucket if it is missing.

    Best effort: returns False (never raises) when Supabase is not
    configured or the check/create fails, so a missing bucket only
    means uploads fail with a clear log until Supabase is reachable.
    """
    client = _get_client()
    if client is None:
        logger.warning(
            "Supabase is not configured; cannot ensure bucket %s",
            EXPORTS_BUCKET,
        )
        return False
    try:
        buckets = client.storage.list_buckets()
        if any(getattr(b, "name", None) == EXPORTS_BUCKET for b in buckets):
            return True
    except Exception:
        logger.exception("Could not list Supabase buckets")
        return False
    try:
        client.storage.create_bucket(
            EXPORTS_BUCKET, options={"public": False}
        )
        logger.info("Created private Supabase bucket %s", EXPORTS_BUCKET)
        return True
    except Exception:
        # A concurrent create racing us is fine; anything else means
        # uploads will fail and be reported per-file.
        logger.exception("Could not create bucket %s", EXPORTS_BUCKET)
        return False
