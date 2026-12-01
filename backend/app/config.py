import os

from dotenv import load_dotenv

load_dotenv()


def _env(name: str, default: str | None = None) -> str | None:
    value = os.getenv(name, default)
    return value if value not in (None, "") else default


MONGODB_URI = _env(
    "MONGODB_URI",
    "mongodb://localhost:27017/",
)
MONGODB_USERNAME = _env("MONGODB_USERNAME")
MONGODB_PASSWORD = _env("MONGODB_PASSWORD")
MONGODB_DATABASE_NAME = _env("MONGODB_DATABASE_NAME", "ilmutreasurer")

# Secondary database holding snapshots and AI history. Falls back to the
# main database when not configured (single-instance deployments).
HISTORY_DATABASE_NAME = _env("HISTORY_DATABASE_NAME")

SUPABASE_URL = _env("SUPABASE_URL")
SUPABASE_SERVICE_KEY = _env("SUPABASE_SECRET_KEY")
