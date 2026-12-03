"""Supabase storage operations used by organization cascade deletes."""

import asyncio
import logging

from app.config import SUPABASE_SERVICE_KEY, SUPABASE_URL

logger = logging.getLogger(__name__)

RECEIPTS_BUCKET = "receipts"
CASH_IN_BUCKET = "cashInImage"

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
