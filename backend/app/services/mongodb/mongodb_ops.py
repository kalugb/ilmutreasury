import asyncio
from typing import Any

from pymongo import MongoClient
from pymongo.collection import Collection
from pymongo.results import DeleteResult, InsertOneResult, UpdateResult

from app.config import (
    AI_DATABASE_NAME,
    HISTORY_DATABASE_NAME,
    MONGODB_DATABASE_NAME,
    MONGODB_PASSWORD,
    MONGODB_URI,
    MONGODB_USERNAME,
)


def build_client() -> MongoClient | None:
    """Create a pymongo client, or return None when the server is unreachable.

    The configured credentials may not match the configured URI (e.g.
    Atlas credentials with a local URI), so the client retries without
    authentication when the authenticated ping fails.
    """
    combos: list[dict[str, Any]] = []
    if MONGODB_USERNAME and MONGODB_PASSWORD:
        combos.append(
            {"username": MONGODB_USERNAME, "password": MONGODB_PASSWORD}
        )
    combos.append({})
    for kwargs in combos:
        client = MongoClient(
            MONGODB_URI, serverSelectionTimeoutMS=3000, **kwargs
        )
        try:
            client.admin.command("ping")
            return client
        except Exception:
            client.close()
    return None


class MongoService:
    """Owns the pymongo client and exposes async thin wrappers.

    pymongo is synchronous, so every call runs in the shared asyncio
    thread-pool executor to keep the event loop unblocked.
    """

    def __init__(self) -> None:
        self.client: MongoClient | None = None
        self.db = None
        self.history_db = None
        self.ai_db = None

    def connect(self) -> None:
        self.client = build_client()
        if self.client is None:
            return
        self.db = self.client[MONGODB_DATABASE_NAME]
        self.history_db = (
            self.client[HISTORY_DATABASE_NAME]
            if HISTORY_DATABASE_NAME
            else self.db
        )
        self.ai_db = (
            self.client[AI_DATABASE_NAME]
            if AI_DATABASE_NAME
            else self.history_db
        )

    def close(self) -> None:
        if self.client is not None:
            self.client.close()
        self.client = None
        self.db = None
        self.history_db = None
        self.ai_db = None

    def collection(self, name: str) -> Collection:
        if self.db is None:
            raise RuntimeError("MongoDB is not connected")
        return self.db[name]

    def history_collection(self, name: str) -> Collection:
        if self.history_db is None:
            raise RuntimeError("MongoDB is not connected")
        return self.history_db[name]

    def _run(self, fn, *args, **kwargs):
        loop = asyncio.get_running_loop()
        return loop.run_in_executor(None, lambda: fn(*args, **kwargs))

    async def create(self, collection: str, doc: dict) -> InsertOneResult:
        return await self._run(self.collection(collection).insert_one, doc)

    async def read(self, collection: str, query: dict) -> dict | None:
        return await self._run(self.collection(collection).find_one, query)

    async def read_many(
        self, collection: str, query: dict, sort: list | None = None
    ) -> list[dict]:
        def _find() -> list[dict]:
            cursor = self.collection(collection).find(query)
            if sort:
                cursor = cursor.sort(sort)
            return list(cursor)

        return await self._run(_find)

    async def update(
        self, collection: str, query: dict, update: dict
    ) -> UpdateResult:
        return await self._run(
            self.collection(collection).update_many, query, update
        )

    async def update_one(
        self, collection: str, query: dict, update: dict
    ) -> UpdateResult:
        return await self._run(
            self.collection(collection).update_one, query, update
        )

    async def upsert_preserving(
        self, collection: str, match: dict, set_fields: dict, insert_defaults: dict
    ) -> tuple[int, str | None]:
        """Upsert where `set_fields` refresh every write and
        `insert_defaults` apply only on first insert, so manual fields
        survive re-syncs. Returns (matched_count, upserted_id).
        """
        result: UpdateResult = await self._run(
            self.collection(collection).update_one,
            match,
            {"$set": set_fields, "$setOnInsert": insert_defaults},
            True,
        )
        upserted_id = (
            str(result.upserted_id) if result.upserted_id else None
        )
        return result.matched_count, upserted_id

    async def delete(self, collection: str, query: dict) -> DeleteResult:
        return await self._run(self.collection(collection).delete_many, query)

    async def count(self, collection: str, query: dict) -> int:
        return await self._run(self.collection(collection).count_documents, query)

    async def count_history(self, collection: str, query: dict) -> int:
        return await self._run(
            self.history_collection(collection).count_documents, query
        )

    async def delete_history(self, collection: str, query: dict) -> DeleteResult:
        return await self._run(
            self.history_collection(collection).delete_many, query
        )
