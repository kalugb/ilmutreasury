"""Supabase GoTrue over REST: tokens in httpOnly cookies, local JWT
verification, throttles. The backend never stores a password (doc 01).

Access/refresh tokens are Supabase's; they live ONLY in cookies scoped
to `/api` so page JavaScript can never read them.
"""

import os
import time
import urllib.parse

import httpx
import jwt
from fastapi import HTTPException, Request, Response

from app.config import FRONTEND_URL, _env

SUPABASE_URL = (_env("SUPABASE_URL") or "").rstrip("/")
SUPABASE_PUBLISHABLE_KEY = _env("SUPABASE_PUBLISHABLE_KEY")
SUPABASE_SECRET_KEY = _env("SUPABASE_SECRET_KEY")

JWT_ISSUER = f"{SUPABASE_URL}/auth/v1" if SUPABASE_URL else None

ACCESS_COOKIE = "sb_access"
REFRESH_COOKIE = "sb_refresh"
REMEMBER_COOKIE = "sb_remember"
PKCE_COOKIE = "sb_pkce"

REFRESH_MAX_AGE = 60 * 60 * 24 * 60  # 60 days
DEFAULT_EXPIRES_IN = 3600

cookie_secure = (_env("COOKIE_SECURE", "false") or "").strip().lower() == "true"

CLAIM_LEGACY_USER = (_env("CLAIM_LEGACY_USER", "true") or "").strip().lower() != "false"

_jwt_client = None


def allowed_origins() -> list[str]:
    """The app's own origins: dev ports, FRONTEND_URL, extras."""
    origins = [
        "http://localhost:5173",
        "http://localhost:8080",
        "http://localhost:80",
        FRONTEND_URL,
    ]
    extras = _env("ALLOWED_ORIGINS") or ""
    for raw in extras.split(","):
        origin = raw.strip().rstrip("/")
        if origin:
            origins.append(origin)
    seen = set()
    unique = []
    for origin in origins:
        if origin and origin not in seen:
            seen.add(origin)
            unique.append(origin)
    return unique


def origin_allowed(origin: str | None) -> bool:
    if not origin:
        return True
    parsed = urllib.parse.urlparse(origin)
    return f"{parsed.scheme}://{parsed.netloc}" in allowed_origins()


def verify_token(token: str) -> dict:
    """Verify a Supabase access token against the project's JWKS.

    Raises jwt.PyJWTError subclasses; the caller maps them to 401/503.
    shortcut: HS256-only projects would need SUPABASE_JWT_SECRET instead.
    """
    global _jwt_client
    if _jwt_client is None:
        _jwt_client = jwt.PyJWKClient(
            f"{SUPABASE_URL}/auth/v1/.well-known/jwks.json",
            cache_keys=True,
            lifespan=3600,
            headers={"apikey": SUPABASE_PUBLISHABLE_KEY or ""},
        )
    key = _jwt_client.get_signing_key_from_jwt(token)
    return jwt.decode(
        token,
        key.key,
        algorithms=["ES256", "RS256"],
        audience="authenticated",
        issuer=JWT_ISSUER,
        options={"require": ["exp", "sub"]},
        leeway=30,
    )


class GoTrueError(Exception):
    """A non-200 reply from GoTrue; `.status` is the HTTP code."""

    def __init__(self, status: int, code: str | None = None, message: str = ""):
        super().__init__(message or code or f"GoTrue error {status}")
        self.status = status
        self.code = code
        self.message = message


async def _gotrue(
    method: str,
    path: str,
    json: dict | None = None,
    params: dict | None = None,
    key: str | None = None,
    bearer: str | None = None,
) -> dict:
    url = f"{SUPABASE_URL}/auth/v1{path}"
    api_key = key or SUPABASE_PUBLISHABLE_KEY or ""
    headers = {"apikey": api_key}
    # Legacy JWT keys are sent as bearer; the sb_* publishable keys must
    # not be (GoTrue rejects them as Authorization headers).
    if bearer:
        headers["Authorization"] = f"Bearer {bearer}"
    elif key is None and api_key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            response = await client.request(
                method, url, json=json, params=params, headers=headers
            )
    except httpx.HTTPError as exc:
        raise HTTPServiceUnavailable from exc
    if response.status_code >= 400:
        code = None
        message = ""
        try:
            body = response.json()
            code = body.get("error_code") or body.get("code") or body.get("msg")
            message = body.get("msg") or body.get("error_description") or ""
        except Exception:
            pass
        raise GoTrueError(response.status_code, code, message)
    try:
        return response.json()
    except Exception:
        return {}


class HTTPServiceUnavailable(Exception):
    pass


async def password_login(email: str, password: str) -> dict:
    return await _gotrue(
        "POST", "/token", params={"grant_type": "password"},
        json={"email": email, "password": password},
    )


async def refresh_session(refresh_token: str) -> dict:
    return await _gotrue(
        "POST", "/token", params={"grant_type": "refresh_token"},
        json={"refresh_token": refresh_token},
    )


async def sign_out(access_token: str) -> None:
    # Best effort: 401s (expired token) are fine.
    try:
        await _gotrue("POST", "/logout", params={"scope": "local"}, bearer=access_token)
    except GoTrueError:
        pass
    except HTTPServiceUnavailable:
        pass


async def admin_create_user(email: str, password: str, username: str) -> dict:
    return await _gotrue(
        "POST", "/admin/users",
        json={
            "email": email,
            "password": password,
            "email_confirm": True,
            "user_metadata": {"username": username},
        },
        key=SUPABASE_SECRET_KEY,
    )


async def admin_set_password(user_id: str, password: str) -> None:
    await _gotrue(
        "PUT", f"/admin/users/{user_id}",
        json={"password": password},
        key=SUPABASE_SECRET_KEY,
    )


async def admin_delete_user(user_id: str) -> None:
    await _gotrue("DELETE", f"/admin/users/{user_id}", key=SUPABASE_SECRET_KEY)


async def admin_list_users_by_email(email: str) -> dict:
    return await _gotrue(
        "GET", "/admin/users", params={"email": email}, key=SUPABASE_SECRET_KEY
    )


async def revoke_all_sessions(email: str, password: str) -> None:
    """Password-login once, then global logout kills every refresh token."""
    session = await password_login(email, password)
    access = session.get("access_token")
    if access:
        try:
            await _gotrue(
                "POST", "/logout", params={"scope": "global"}, bearer=access
            )
        except GoTrueError:
            pass


async def exchange_code(auth_code: str, code_verifier: str) -> dict:
    return await _gotrue(
        "POST", "/token", params={"grant_type": "pkce"},
        json={"auth_code": auth_code, "code_verifier": code_verifier},
    )


def remembered(request: Request) -> bool:
    return request.cookies.get(REMEMBER_COOKIE) == "1"


def set_session_cookies(response: Response, session: dict, remember: bool) -> None:
    expires_in = int(session.get("expires_in") or DEFAULT_EXPIRES_IN)
    common = {"httponly": True, "samesite": "lax", "secure": cookie_secure}
    response.set_cookie(
        ACCESS_COOKIE,
        session["access_token"],
        max_age=expires_in if remember else None,
        path="/api",
        **common,
    )
    response.set_cookie(
        REFRESH_COOKIE,
        session["refresh_token"],
        max_age=REFRESH_MAX_AGE if remember else None,
        path="/api/auth",
        **common,
    )
    if remember:
        response.set_cookie(
            REMEMBER_COOKIE, "1", max_age=REFRESH_MAX_AGE, path="/api/auth", **common
        )
    else:
        response.delete_cookie(REMEMBER_COOKIE, path="/api/auth")


def clear_session_cookies(response: Response) -> None:
    for name, path in (
        (ACCESS_COOKIE, "/api"),
        (REFRESH_COOKIE, "/api/auth"),
        (REMEMBER_COOKIE, "/api/auth"),
    ):
        response.delete_cookie(name, path=path)


class Throttle:
    """In-process sliding window. shortcut: move to Redis if more than
    one worker is used.
    """

    def __init__(self, limit: int, window_seconds: int):
        self.limit = limit
        self.window = window_seconds
        self._hits: dict[str, list[float]] = {}

    def check(self, key: str) -> None:
        now = time.monotonic()
        recent = [
            t for t in self._hits.get(key, []) if now - t < self.window
        ]
        if len(recent) >= self.limit:
            raise _Throttled()
        self._hits[key] = recent

    def fail(self, key: str) -> None:
        now = time.monotonic()
        self._hits.setdefault(key, []).append(now)
        # Keep the dict bounded.
        self._hits[key] = [t for t in self._hits[key] if now - t < self.window]

    def reset(self, key: str) -> None:
        self._hits.pop(key, None)


class _Throttled(HTTPException):
    def __init__(self):
        super().__init__(
            status_code=429,
            detail="Too many attempts. Try again in a few minutes.",
        )


login_throttle = Throttle(5, 15 * 60)
register_throttle = Throttle(10, 3600)
send_ip_throttle = Throttle(20, 3600)
send_email_throttle = Throttle(5, 3600)
guess_throttle = Throttle(30, 3600)


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"
