import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.routers import (
    agent,
    ai_history,
    auth,
    cashin,
    dashboard,
    google_connect,
    google_drive,
    organization,
    reimbursement,
    teams,
    users,
)
from app.services import duplicates
from app.services.auth import allowed_origins, origin_allowed
from app.services.google import drive_tokens
from app.services.mongodb.mongodb_ops import MongoService

logging.basicConfig(level=logging.INFO)

mongo_service = MongoService()
mongo_service.connect()


@asynccontextmanager
async def lifespan(app: FastAPI):
    if mongo_service.client is not None:
        try:
            count = drive_tokens.connected_count(mongo_service.db)
            logging.getLogger(__name__).info(
                "Google Drive connections: %d", count
            )
        except Exception:
            pass
        # Best-effort user + email-code indexes (doc 01 §14).
        from fastapi.concurrency import run_in_threadpool

        from app.services import email_codes, users

        for label, ensure in (
            ("user indexes", users.ensure_indexes),
            ("email code indexes", email_codes.ensure_indexes),
        ):
            try:
                await run_in_threadpool(ensure, mongo_service.db)
            except Exception as exc:
                logging.getLogger(__name__).warning(
                    "Could not create %s: %s", label, exc
                )
        # Best-effort duplicate-detection indexes (doc 06 §2.2).
        try:
            await run_in_threadpool(duplicates.ensure_indexes, mongo_service)
        except Exception:
            logging.getLogger(__name__).exception(
                "Could not create receipt indexes"
            )
        # Best-effort AI history indexes (doc 16 §2.3: 14-day TTL etc.).
        try:
            from app.services.ai import history as ai_history_service

            await run_in_threadpool(
                ai_history_service.ensure_indexes, mongo_service.history_db
            )
        except Exception:
            logging.getLogger(__name__).exception(
                "Could not create AI history indexes"
            )
        # Best-effort reimbursement receipt-link index (doc 11 §3).
        try:
            await run_in_threadpool(reimbursement.ensure_indexes, mongo_service)
        except Exception:
            logging.getLogger(__name__).exception(
                "Could not create the reimbursement receipt-link index"
            )
        # Doc 15: ensure the private agentExports bucket exists (best
        # effort — a missing bucket only breaks uploads) …
        try:
            from app.services.supabase import supabase_ops

            await run_in_threadpool(supabase_ops.ensure_exports_bucket)
        except Exception:
            logging.getLogger(__name__).exception(
                "Could not ensure the agentExports bucket"
            )
        # … and sweep export files older than 30 days (startup only).
        try:
            from app.routers.agent import sweep_expired_exports

            await run_in_threadpool(
                sweep_expired_exports, mongo_service.ai_db
            )
        except Exception:
            logging.getLogger(__name__).exception(
                "Could not sweep expired export files"
            )
    app.state.mongo = mongo_service
    app.state.history_mongo = mongo_service.history_db
    app.state.ai_mongo = mongo_service.ai_db
    yield
    mongo_service.close()


app = FastAPI(lifespan=lifespan)


@app.middleware("http")
async def reject_foreign_origin(request: Request, call_next):
    """CSRF backstop: SameSite=Lax cookies plus this Origin check on
    every state-changing method (doc 01 §13)."""
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        if origin and not origin_allowed(origin):
            return JSONResponse({"detail": "Cross-site request blocked"}, 403)
    return await call_next(request)


# CORS is added after the guard so it is outermost and answers
# preflights first.
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(ai_history.router)
app.include_router(agent.router)
app.include_router(google_drive.router)
app.include_router(organization.router)
app.include_router(cashin.router)
app.include_router(dashboard.router)
app.include_router(reimbursement.router)
app.include_router(teams.router)
app.include_router(users.router)
app.include_router(google_connect.router)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"message": "Hello from FastAPI!"}
