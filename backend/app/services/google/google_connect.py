"""Google OAuth (web redirect flow, PKCE) for Drive connections.

The OAuth `state` is an encrypted, 10-minute token carrying the user
key and PKCE verifier, so the callback needs no server-side session
storage and the user cannot be swapped via a query param.
"""

import json
import secrets

from google_auth_oauthlib.flow import Flow

from app.config import (
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    GOOGLE_OAUTH_REDIRECT_URI,
    FRONTEND_URL,
)
from app.services import crypto

SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]
CREDENTIALS_FILE = "google_creds/credentials_web.json"
STATE_TTL = 600


def redirect_uri() -> str:
    return GOOGLE_OAUTH_REDIRECT_URI


def frontend_url() -> str:
    return FRONTEND_URL


def _client_config() -> dict:
    if GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET:
        return {
            "web": {
                "client_id": GOOGLE_CLIENT_ID,
                "client_secret": GOOGLE_CLIENT_SECRET,
                "auth_uri": "https://accounts.google.com/o/oauth2/auth",
                "token_uri": "https://oauth2.googleapis.com/token",
                "redirect_uris": [redirect_uri()],
            }
        }
    try:
        with open(CREDENTIALS_FILE, encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError as exc:
        raise RuntimeError("google_creds/credentials.json is missing") from exc


def _flow(**kwargs) -> Flow:
    flow = Flow.from_client_config(_client_config(), scopes=SCOPES, **kwargs)
    # The credentials file may not carry redirect_uris; Google rejects
    # the request without it ("Missing required parameter: redirect_uri").
    flow.redirect_uri = redirect_uri()
    return flow


def authorization_url(user_key: str) -> tuple[str, str]:
    """Consent URL plus the encrypted state (the caller ignores the
    returned state; it rides inside the URL)."""
    verifier = secrets.token_urlsafe(64)
    state = crypto.encrypt(json.dumps({"u": user_key, "v": verifier}))
    flow = _flow(code_verifier=verifier)
    url, state_out = flow.authorization_url(
        access_type="offline", prompt="consent", state=state
    )
    return url, state_out


def account_email(creds) -> str | None:
    """The connected account's email, or None on any error (blocking)."""
    try:
        from googleapiclient.discovery import build

        service = build("drive", "v3", credentials=creds, cache_discovery=False)
        about = service.about().get(fields="user(emailAddress)").execute()
        return (about.get("user") or {}).get("emailAddress")
    except Exception:
        return None


def finish_authorization(code: str, state: str) -> tuple[str, str, str | None]:
    """Exchange the code for tokens (blocking).

    Returns (user_key, creds_json, account_email). Raises
    crypto.InvalidToken for forged/expired state and ValueError when
    Google returned no refresh token.
    """
    data = json.loads(crypto.decrypt(state, ttl=STATE_TTL))
    flow = _flow(code_verifier=data["v"], state=state)
    flow.redirect_uri = redirect_uri()
    flow.fetch_token(code=code)
    creds = flow.credentials
    if not creds.refresh_token:
        raise ValueError("Google returned no refresh token")
    return data["u"], creds.to_json(), account_email(creds)
