"""Dev-mode auth: session cookie in/out plus auto-login as the default
user so the app never blocks on the login screen.

Real credential flows (signup/verify/forgot/reset, Google OAuth) are
stubs until their feature docs are implemented.
"""

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel

from app.services.users import (
    USERS_COLLECTION,
    SESSION_COOKIE,
    get_current_user,
    issue_session,
    revoke_session,
    user_key_for_token,
)

router = APIRouter(prefix="/api", tags=["auth"])

DEFAULT_USER_KEY = "1"

NOT_AVAILABLE = "Not available yet"


class SignInRequest(BaseModel):
    username: str = ""
    password: str = ""
    code: str | None = None


class ProfileUpdate(BaseModel):
    displayName: str | None = None


def _public_user(user: dict) -> dict:
    return {
        "userKey": user.get("userKey"),
        "username": user.get("username"),
        "displayName": user.get("displayName"),
        "email": user.get("email"),
    }


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        token,
        httponly=True,
        samesite="lax",
        path="/",
    )


def _mongo(request: Request):
    mongo = request.app.state.mongo
    if mongo is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database not available",
        )
    return mongo


async def ensure_default_user(mongo) -> dict:
    """The default dev user (userKey "1") owns everything in dev mode."""
    user = await mongo.read(USERS_COLLECTION, {"userKey": DEFAULT_USER_KEY})
    if user is not None:
        return user
    doc = {
        "userKey": DEFAULT_USER_KEY,
        "username": "daniel",
        "displayName": "Daniel Yong",
        "email": "daniel@localhost",
    }
    await mongo.create(USERS_COLLECTION, doc)
    return doc


@router.get("/auth/session")
async def auth_session(
    request: Request,
    response: Response,
    session: str | None = Cookie(default=None, alias=SESSION_COOKIE),
):
    """Boot the session; without a valid cookie, auto-login the default user."""
    mongo = _mongo(request)
    user_key = user_key_for_token(session)
    if user_key is not None:
        user = await mongo.read(USERS_COLLECTION, {"userKey": user_key})
        if user is not None:
            return {"user": _public_user(user)}
    # Dev auto-login: mint a session for the default user.
    user = await ensure_default_user(mongo)
    token = issue_session(DEFAULT_USER_KEY)
    _set_session_cookie(response, token)
    return {"user": _public_user(user)}


@router.post("/auth/signin")
async def signin(payload: SignInRequest, request: Request, response: Response):
    mongo = _mongo(request)
    if not payload.username.strip() or not payload.password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Username or password is incorrect.",
        )
    name = payload.username.strip().lower()
    for field in ("username", "email"):
        user = await mongo.read(USERS_COLLECTION, {field: name})
        if user is not None:
            break
    else:
        # Dev mode: any username signs in as the default user.
        user = await ensure_default_user(mongo)
    token = issue_session(user["userKey"])
    _set_session_cookie(response, token)
    return {"user": _public_user(user)}


@router.post("/auth/signout")
async def signout(
    response: Response,
    session: str | None = Cookie(default=None, alias=SESSION_COOKIE),
):
    if session:
        revoke_session(session)
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


@router.post("/auth/refresh")
async def refresh(
    session: str | None = Cookie(default=None, alias=SESSION_COOKIE),
):
    if user_key_for_token(session) is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired"
        )
    return {"ok": True}


# Credential flows arrive with the auth feature doc.
@router.post("/auth/signup")
@router.post("/auth/verify")
@router.post("/auth/forgot")
@router.post("/auth/reset")
async def auth_not_available():
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST, detail=NOT_AVAILABLE
    )


@router.get("/users")
async def list_users(request: Request):
    # Dev-only roster backing the team member picker; the stored team
    # members are still free-form {name, role} entries.
    user = await get_current_user(request.cookies.get(SESSION_COOKIE))
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Not signed in"
        )
    mongo = _mongo(request)
    docs = await mongo.read_many(USERS_COLLECTION, {})
    return [
        {
            "id": doc.get("userKey"),
            "username": doc.get("username"),
            "displayName": doc.get("displayName") or doc.get("username"),
        }
        for doc in docs
    ]


@router.get("/me")
async def get_profile(request: Request):
    user = await get_current_user(request.cookies.get(SESSION_COOKIE))
    return _public_user(user)


@router.patch("/me")
async def update_profile(
    payload: ProfileUpdate,
    request: Request,
):
    user = await get_current_user(request.cookies.get(SESSION_COOKIE))
    mongo = _mongo(request)
    update = {}
    if payload.displayName is not None:
        update["displayName"] = payload.displayName.strip() or user.get(
            "displayName"
        )
    if update:
        await mongo.update_one(
            USERS_COLLECTION, {"userKey": user["userKey"]}, {"$set": update}
        )
        user = await mongo.read(USERS_COLLECTION, {"userKey": user["userKey"]})
    return _public_user(user)


# Google Drive integration arrives with its feature doc; stubs keep the
# Settings page rendering without error toasts.
@router.get("/me/google")
async def google_status():
    return {"connected": False, "email": None}


@router.post("/me/google/connect")
@router.post("/me/google/disconnect")
async def google_stub():
    return {"connected": False, "email": None}
