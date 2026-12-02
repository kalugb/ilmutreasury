import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.routers import (
    agent,
    auth,
    google_connect,
    google_drive,
    organization,
    teams,
    users,
)
from app.services import duplicates
from app.services.google import drive_tokens
from app.services.mongodb.mongodb_ops import MongoService

logging.basicConfig(level=logging.INFO)

mongo_service = MongoService()
mongo_service.connect()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Dev default user (userKey "1") exists before the first session.
    if mongo_service.client is not None:
        from app.routers.auth import ensure_default_user

        await ensure_default_user(mongo_service)
        try:
            count = drive_tokens.connected_count(mongo_service.db)
            logging.getLogger(__name__).info(
                "Google Drive connections: %d", count
            )
        except Exception:
            pass
        # Best-effort duplicate-detection indexes (doc 06 §2.2).
        try:
            from fastapi.concurrency import run_in_threadpool

            await run_in_threadpool(duplicates.ensure_indexes, mongo_service)
        except Exception:
            logging.getLogger(__name__).exception(
                "Could not create receipt indexes"
            )
    app.state.mongo = mongo_service
    app.state.history_mongo = mongo_service.history_db
    yield
    mongo_service.close()


app = FastAPI(lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(agent.router)
app.include_router(google_drive.router)
app.include_router(organization.router)
app.include_router(teams.router)
app.include_router(users.router)
app.include_router(google_connect.router)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"message": "Hello from FastAPI!"}
