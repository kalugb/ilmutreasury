"""Auth routes (doc 01 §10): Supabase GoTrue sessions in httpOnly
cookies, email verification codes, password reset, Google PKCE sign-in.

Only /api/auth/* is reachable without a session (plus the Drive OAuth
callback in google_connect). Dev auto-login is gone.
"""

import asyncio
import base64
import hashlib
import secrets
import time
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel
from pymongo.errors import DuplicateKeyError

from app.config import FRONTEND_URL
from app.models.auth import (
    ForgotPasswordRequest,
    LoginRequest,
    RegisterRequest,
    ResendCodeRequest,
    ResetPasswordRequest,
    VerifyEmailRequest,
)
from app.services import auth as auth_service
from app.services import email_codes, mailer, users

router = APIRouter(prefix="/api", tags=["auth"])

BAD_LOGIN = "Invalid username/email or password."

# Detached mail tasks (keep references so they are not garbage-collected).
_pending_mail: set[asyncio.Task] = set()


def _db(request: Request):
    mongo = request.app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database not available",
        )
    return mongo


def _public_user(user: dict) -> dict:
    return users.public(user)


async def _open_session(
    request: Request, response: Response, session: dict, provider: str, remember: bool
) -> dict:
    mongo = _db(request)
    user = await users.ensure_account(mongo, session["user"], provider)
    if user.get("status", "active") != "active":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="This account is disabled"
        )
    if user.get("emailVerified") is False:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "email_not_verified",
                "email": user.get("email"),
                "message": "Verify your email to continue.",
            },
        )
    auth_service.set_session_cookies(response, session, remember)
    return {
        "user": _public_user(user),
        "expiresIn": int(session.get("expires_in") or auth_service.DEFAULT_EXPIRES_IN),
    }


async def _send_code(request: Request, email: str, purpose: str) -> None:
    """Issue the code and mail it without blocking the reply.

    The reply does not wait for SMTP, so its timing reveals nothing
    about whether the email exists.
    """
    mongo = _db(request)
    try:
        code = await email_codes.issue(mongo.db, email, purpose)
    except HTTPException as exc:
        if exc.status_code == 429:
            # Cooldown: nothing sent, no error surfaced.
            return
        raise
    try:
        task = asyncio.create_task(mailer.send_code(email, purpose, code))
        _pending_mail.add(task)
        task.add_done_callback(_pending_mail.discard)
    except Exception as exc:
        print(f"Could not send the {purpose} code: {type(exc).__name__}")


async def _count(request: Request, email: str) -> None:
    """Record a hit on both send throttles; counted whether or not the
    email exists so the counters reveal nothing."""
    ip = auth_service.client_ip(request)
    for throttle, key in (
        (auth_service.send_ip_throttle, ip),
        (auth_service.send_email_throttle, email),
    ):
        throttle.check(key)
        throttle.fail(key)


def _supabase_error(exc: auth_service.GoTrueError) -> HTTPException:
    if exc.status == 409 or exc.code in (
        "email_exists",
        "user_already_exists",
        "identity_already_exists",
    ):
        return HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="That email is already registered.",
        )
    if exc.status == 422:
        if exc.code == "weak_password":
            return HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="That password is too weak.",
            )
        return HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="That email or password was rejected.",
        )
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Sign-in service unavailable",
    )


async def _supabase_id_for(email: str) -> str:
    """The GoTrue user id for an email, via the admin API."""
    try:
        body = await auth_service.admin_list_users_by_email(email)
    except auth_service.GoTrueError as exc:
        raise _supabase_error(exc)
    found = [
        u for u in body.get("users", []) if (u.get("email") or "").lower() == email
    ]
    if not found:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Sign-in service unavailable",
        )
    return found[0]["id"]


async def _admin_delete_by_email(email: str) -> None:
    try:
        user_id = await _supabase_id_for(email)
        await auth_service.admin_delete_user(user_id)
    except Exception:
        pass


@router.post("/auth/register", status_code=201)
async def register(payload: RegisterRequest, request: Request):
    ip = auth_service.client_ip(request)
    auth_service.register_throttle.check(ip)
    auth_service.register_throttle.fail(ip)
    await _count(request, payload.email)

    mongo = _db(request)
    existing = await mongo.read(users.USERS_COLLECTION, {"username": payload.username})
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="That username is taken."
        )
    try:
        await auth_service.admin_create_user(
            payload.email, payload.password, payload.username
        )
    except auth_service.GoTrueError as exc:
        raise _supabase_error(exc)
    try:
        user_id = await _supabase_id_for(payload.email)
        await users.create_account(
            mongo,
            {"id": user_id, "email": payload.email},
            provider="email",
            email_verified=False,
            username=payload.username,
            display_name=payload.username,
        )
    except DuplicateKeyError:
        await _admin_delete_by_email(payload.email)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="That username or email is already taken.",
        )
    except Exception:
        # No half-made account.
        await _admin_delete_by_email(payload.email)
        raise
    await _send_code(request, payload.email, "verify")
    return {"verificationRequired": True, "email": payload.email}


@router.post("/auth/verify-email")
async def verify_email(payload: VerifyEmailRequest, request: Request):
    mongo = _db(request)
    ip = auth_service.client_ip(request)
    auth_service.guess_throttle.check(ip)
    auth_service.guess_throttle.fail(ip)
    await email_codes.check(mongo.db, payload.email, "verify", payload.code)
    await users.mark_email_verified(mongo.db, payload.email)
    return {"ok": True}


@router.post("/auth/resend-code")
async def resend_code(payload: ResendCodeRequest, request: Request):
    mongo = _db(request)
    await _count(request, payload.email)
    profile = await mongo.read(users.USERS_COLLECTION, {"email": payload.email})
    if profile is not None and profile.get("emailVerified") is False:
        await _send_code(request, payload.email, "verify")
    return {"ok": True}


@router.post("/auth/forgot-password")
async def forgot_password(payload: ForgotPasswordRequest, request: Request):
    mongo = _db(request)
    await _count(request, payload.email)
    profile = await mongo.read(users.USERS_COLLECTION, {"email": payload.email})
    if (
        profile is not None
        and profile.get("authProvider") == "email"
        and profile.get("status", "active") == "active"
    ):
        # Google-only accounts have no password, so none is sent.
        await _send_code(request, payload.email, "reset")
    return {
        "ok": True,
        "message": "If that email has an account, we sent a code to it.",
    }


@router.post("/auth/reset-password")
async def reset_password(payload: ResetPasswordRequest, request: Request):
    mongo = _db(request)
    ip = auth_service.client_ip(request)
    auth_service.guess_throttle.check(ip)
    auth_service.guess_throttle.fail(ip)
    await email_codes.check(mongo.db, payload.email, "reset", payload.code)
    profile = await mongo.read(users.USERS_COLLECTION, {"email": payload.email})
    if profile is None or not profile.get("authId"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=email_codes.BAD_CODE
        )
    try:
        await auth_service.admin_set_password(profile["authId"], payload.newPassword)
    except auth_service.GoTrueError as exc:
        raise _supabase_error(exc)
    # The code proves ownership of the mailbox.
    await users.mark_email_verified(mongo.db, payload.email)
    try:
        await auth_service.revoke_all_sessions(payload.email, payload.newPassword)
    except Exception:
        print("Could not revoke the other sessions after a password reset")
    auth_service.login_throttle.reset(f"{ip}|{payload.email}")
    return {"ok": True}


@router.post("/auth/login")
async def login(payload: LoginRequest, request: Request, response: Response):
    mongo = _db(request)
    identifier = payload.identifier
    ip = auth_service.client_ip(request)
    throttle_key = f"{ip}|{identifier}"
    auth_service.login_throttle.check(throttle_key)
    try:
        email = identifier
        if "@" not in identifier:
            profile = await mongo.read(
                users.USERS_COLLECTION, {"username": identifier}
            )
            # Unknown users and wrong passwords are indistinguishable.
            email = (profile or {}).get("email") or identifier
        try:
            session = await auth_service.password_login(email, payload.password)
        except auth_service.GoTrueError as exc:
            if exc.status in (400, 401, 422):
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED, detail=BAD_LOGIN
                )
            raise _supabase_error(exc)
        result = await _open_session(
            request, response, session, "email", payload.remember
        )
        auth_service.login_throttle.reset(throttle_key)
        return result
    except HTTPException as exc:
        if exc.status_code == 401:
            auth_service.login_throttle.fail(throttle_key)
        if (
            exc.status_code == 403
            and isinstance(exc.detail, dict)
            and exc.detail.get("code") == "email_not_verified"
        ):
            # The sign-up code may have expired; mail a fresh one.
            unverified = exc.detail.get("email") or email
            try:
                await _count(request, unverified)
                await _send_code(request, unverified, "verify")
            except HTTPException:
                pass
        raise


@router.post("/auth/refresh")
async def refresh(request: Request, response: Response):
    refresh_token = request.cookies.get(auth_service.REFRESH_COOKIE)
    if not refresh_token:
        return _expired()
    try:
        session = await auth_service.refresh_session(refresh_token)
    except auth_service.GoTrueError as exc:
        if exc.status in (400, 401, 403, 422):
            return _expired()
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Sign-in service unavailable",
        )
    remember = auth_service.remembered(request)
    try:
        return await _open_session(request, response, session, "email", remember)
    except HTTPException as exc:
        if exc.status_code in (401, 403):
            reply = JSONResponse(
                {"detail": _detail_message(exc)}, exc.status_code
            )
            auth_service.clear_session_cookies(reply)
            return reply
        raise


def _expired() -> JSONResponse:
    # Refresh tokens rotate (single use); the client must serialize
    # refreshes.
    reply = JSONResponse({"detail": "Session expired"}, 401)
    auth_service.clear_session_cookies(reply)
    return reply


def _detail_message(exc: HTTPException):
    detail = exc.detail
    if isinstance(detail, dict):
        return detail.get("message") or detail.get("code") or "Not signed in"
    return detail


@router.post("/auth/logout")
async def logout(request: Request, response: Response):
    access = request.cookies.get(auth_service.ACCESS_COOKIE)
    if access:
        await auth_service.sign_out(access)
    auth_service.clear_session_cookies(response)
    return {"ok": True}


@router.get("/auth/session")
async def auth_session(
    request: Request, user: dict = Depends(users.get_current_user)
):
    expires_in = 0
    claims = getattr(request.state, "claims", None)
    if claims and claims.get("exp"):
        expires_in = max(0, int(claims["exp"] - time.time()))
    return {"user": _public_user(user), "expiresIn": expires_in}


@router.get("/auth/google/start")
async def google_start(remember: bool = False):
    verifier = secrets.token_urlsafe(48)
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .decode()
        .rstrip("=")
    )
    params = urlencode(
        {
            "provider": "google",
            "redirect_to": f"{FRONTEND_URL}/api/auth/google/callback",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    reply = RedirectResponse(
        f"{auth_service.SUPABASE_URL}/auth/v1/authorize?{params}",
        status_code=302,
    )
    reply.set_cookie(
        auth_service.PKCE_COOKIE,
        f"{'1' if remember else '0'}:{verifier}",
        max_age=600,
        httponly=True,
        samesite="lax",
        secure=auth_service.cookie_secure,
        path="/api/auth",
    )
    return reply


@router.get("/auth/google/callback")
async def google_callback(request: Request):
    mongo = request.app.state.mongo

    def _finish(target: str) -> RedirectResponse:
        reply = RedirectResponse(target, status_code=302)
        reply.delete_cookie(auth_service.PKCE_COOKIE, path="/api/auth")
        return reply

    error = request.query_params.get("error")
    code = request.query_params.get("code")
    raw = request.cookies.get(auth_service.PKCE_COOKIE) or ""
    verifier = raw.split(":", 1)[1] if ":" in raw else None
    remember = raw.startswith("1:")

    if error or not code or not verifier:
        return _finish(f"{FRONTEND_URL}/?auth=error")

    try:
        session = await auth_service.exchange_code(code, verifier)
        user = await users.ensure_account(mongo, session["user"], "google")
        if user.get("status", "active") != "active":
            return _finish(f"{FRONTEND_URL}/?auth=disabled")
        if user.get("emailVerified") is False:
            return _finish(f"{FRONTEND_URL}/?auth=error")
        reply = _finish(FRONTEND_URL + "/")
        auth_service.set_session_cookies(reply, session, remember)
        return reply
    except Exception as exc:
        # Includes a Google email colliding with an existing profile.
        print(f"Google sign-in failed: {type(exc).__name__}")
        return _finish(f"{FRONTEND_URL}/?auth=error")


# --- /api/users roster + /api/me (doc 02 territory, kept working) ---


class ProfileUpdate(BaseModel):
    displayName: str | None = None


@router.get("/users")
async def list_users(request: Request, user: dict = Depends(users.get_current_user)):
    mongo = _db(request)
    docs = await mongo.read_many(users.USERS_COLLECTION, {})
    return [
        {
            "id": doc.get("userKey"),
            "username": doc.get("username"),
            "displayName": doc.get("displayName") or doc.get("username"),
        }
        for doc in docs
    ]


@router.get("/me")
async def get_profile(user: dict = Depends(users.get_current_user)):
    return _public_user(user)


@router.patch("/me")
async def update_profile(
    payload: ProfileUpdate,
    request: Request,
    user: dict = Depends(users.get_current_user),
):
    if payload.displayName is not None:
        mongo = _db(request)
        await mongo.update_one(
            users.USERS_COLLECTION,
            {"userKey": user["userKey"]},
            {"$set": {"displayName": payload.displayName.strip() or user.get("displayName")}},
        )
        user = await mongo.read(users.USERS_COLLECTION, {"userKey": user["userKey"]})
    return _public_user(user)
