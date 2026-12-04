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

# Database holding agent export file records (ai.exportFiles). Falls back
# to the history database when not configured.
AI_DATABASE_NAME = _env("AI_DATABASE_NAME")

SUPABASE_URL = _env("SUPABASE_URL")
SUPABASE_SERVICE_KEY = _env("SUPABASE_SECRET_KEY")

# Google Drive integration (doc 09). TOKEN_ENCRYPTION_KEY is a Fernet
# key encrypting OAuth tokens at rest; losing it means every user must
# reconnect.
TOKEN_ENCRYPTION_KEY = _env("TOKEN_ENCRYPTION_KEY")
GOOGLE_CLIENT_ID = _env("GOOGLE_CLIENT_ID")
GOOGLE_CLIENT_SECRET = _env("GOOGLE_CLIENT_SECRET")
GOOGLE_OAUTH_REDIRECT_URI = _env(
    "GOOGLE_OAUTH_REDIRECT_URI",
    "http://localhost:8000/api/connect/google/callback",
)
FRONTEND_URL = (_env("FRONTEND_URL", "http://localhost:5173") or "").rstrip("/")
