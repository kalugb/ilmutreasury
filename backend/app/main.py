import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.routers import organization, teams
from app.services.mongodb.mongodb_ops import MongoService

logging.basicConfig(level=logging.INFO)

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

mongo_service = MongoService()
mongo_service.connect()
app.state.mongo = mongo_service
app.state.history_mongo = mongo_service.history_db

app.include_router(organization.router)
app.include_router(teams.router)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"message": "Hello from FastAPI!"}
