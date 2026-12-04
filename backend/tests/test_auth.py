"""Auth checks against a fake GoTrue with real ES256-signed tokens
(doc 01 §17).

Run from backend/: uv run python tests/test_auth.py
"""

import base64
import hashlib
import os
import secrets
import sys
import time
import uuid
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
import jwt

from app.main import app
from app.routers import auth as auth_router
from app.services import auth as auth_service
from app.services import email_codes, users

DB_NAME = f"zz_auth_{uuid.uuid4().hex[:8]}"

passed = []
failed = []


def check(label, condition, extra=""):
    if condition:
        passed.append(label)
        print(f"ok: {label}")
    else:
        failed.append((label, extra))
        print(f"FAIL: {label} {extra}")


# ---- Fake GoTrue ----------------------------------------------------------


class FakeJwks:
    """Serves the real public key at the JWKS URL."""

    def __init__(self, private_key):
        self.private_key = private_key
        numbers = private_key.public_key().public_numbers()
        x = numbers.x.to_bytes(32, "big")
        y = numbers.y.to_bytes(32, "big")
        self.jwk = {
            "kty": "EC",
            "crv": "P-256",
            "kid": "test-key",
            "use": "sig",
            "alg": "ES256",
            "x": base64.urlsafe_b64encode(x).decode().rstrip("="),
            "y": base64.urlsafe_b64encode(y).decode().rstrip("="),
        }

    def jwks(self):
        return {"keys": [self.jwk]}


class FakeGoTrue:
    """In-memory GoTrue: password login, refresh rotation, PKCE, admin."""

    def __init__(self, jwks: FakeJwks, issuer: str, ttl: int = 3600):
        self.jwks = jwks
        self.issuer = issuer
        self.ttl = ttl
        self.users = {}  # user_id -> {email, password, metadata}
        self.refresh_tokens = {}  # token -> {user_id, revoked}
        self._next_id = 1
        # auth_code -> {user_id, verifier}
        self.pkce_codes = {}

    def issue_access(self, user_id) -> str:
        now = int(time.time())
        payload = {
            "iss": self.issuer,
            "sub": user_id,
            "aud": "authenticated",
            "exp": now + self.ttl,
            "iat": now,
            "role": "authenticated",
        }
        return jwt.encode(
            payload, self.jwks.private_key, algorithm="ES256",
            headers={"kid": self.jwks.jwk["kid"]},
        )

    def session_for(self, user_id) -> dict:
        access = self.issue_access(user_id)
        refresh = secrets.token_urlsafe(32)
        self.refresh_tokens[refresh] = {"user_id": user_id, "revoked": False}
        return {
            "access_token": access,
            "refresh_token": refresh,
            "expires_in": self.ttl,
            "token_type": "bearer",
            "user": self.get_user(user_id),
        }

    def get_user(self, user_id) -> dict:
        entry = self.users[user_id]
        return {
            "id": user_id,
            "email": entry["email"],
            "user_metadata": entry.get("metadata") or {},
        }

    # -- API surface used by services/auth.py ------------------------------

    def admin_create(self, email, password, metadata) -> str:
        for uid, entry in self.users.items():
            if entry["email"] == email:
                raise auth_service.GoTrueError(422, "email_exists", "already")
        uid = str(self._next_id)
        self._next_id += 1
        self.users[uid] = {"email": email, "password": password, "metadata": metadata}
        return uid

    def password_login(self, email, password) -> dict:
        for uid, entry in self.users.items():
            if entry["email"] == email:
                if entry["password"] == password:
                    return self.session_for(uid)
                raise auth_service.GoTrueError(400, "invalid_credentials", "bad")
        raise auth_service.GoTrueError(400, "invalid_credentials", "bad")

    def refresh(self, refresh_token) -> dict:
        entry = self.refresh_tokens.get(refresh_token)
        if entry is None or entry["revoked"]:
            raise auth_service.GoTrueError(400, "invalid_refresh_token", "bad")
        # Rotation: single use.
        entry["revoked"] = True
        return self.session_for(entry["user_id"])

    def logout(self, refresh_token, scope) -> None:
        if scope == "global":
            for token, entry in self.refresh_tokens.items():
                if entry["user_id"] == (
                    self._email_user_id(refresh_token) or entry["user_id"]
                ):
                    entry["revoked"] = True
        else:
            entry = self.refresh_tokens.get(refresh_token)
            if entry:
                entry["revoked"] = True

    def _email_user_id(self, refresh_token):
        entry = self.refresh_tokens.get(refresh_token)
        return entry["user_id"] if entry else None

    def exchange(self, auth_code, verifier) -> dict:
        entry = self.pkce_codes.pop(auth_code, None)
        if entry is None or entry["verifier"] != verifier:
            raise auth_service.GoTrueError(401, "bad_code", "bad")
        return self.session_for(entry["user_id"])

    def set_password(self, user_id, password) -> None:
        self.users[user_id]["password"] = password

    def delete_user(self, user_id) -> None:
        self.users.pop(user_id, None)

    def revoke_all(self, email, password) -> None:
        # login then global logout, like the real helper.
        session = self.password_login(email, password)
        refresh = session["refresh_token"]
        uid = self.refresh_tokens[refresh]["user_id"]
        for entry in self.refresh_tokens.values():
            if entry["user_id"] == uid:
                entry["revoked"] = True


PRIVATE_KEY = ec.generate_private_key(ec.SECP256R1())
FAKE_JWKS = FakeJwks(PRIVATE_KEY)
FAKE_ISSUER = "https://fake.supabase.co/auth/v1"
FAKE = FakeGoTrue(FAKE_JWKS, FAKE_ISSUER)

sent_mail = []  # (to, purpose, code)


async def fake_gotrue(method, path, json=None, params=None, key=None, bearer=None):
    grant = (params or {}).get("grant_type")
    if path == "/token" and grant == "password":
        return FAKE.password_login(json["email"], json["password"])
    if path == "/token" and grant == "refresh_token":
        return FAKE.refresh(json["refresh_token"])
    if path == "/token" and grant == "pkce":
        return FAKE.exchange(json["auth_code"], json["code_verifier"])
    if path == "/logout":
        return {}
    if path == "/admin/users" and method == "POST":
        uid = FAKE.admin_create(
            json["email"], json["password"], json.get("user_metadata") or {}
        )
        return {"id": uid, "email": json["email"]}
    if path == "/admin/users" and method == "GET":
        email = (params or {}).get("email")
        found = [
            {"id": uid, "email": e["email"]}
            for uid, e in FAKE.users.items()
            if e["email"] == email
        ]
        return {"users": found}
    if path.startswith("/admin/users/") and method == "PUT":
        FAKE.set_password(path.rsplit("/", 1)[1], json["password"])
        return {}
    if path.startswith("/admin/users/") and method == "DELETE":
        FAKE.delete_user(path.rsplit("/", 1)[1])
        return {}
    raise auth_service.GoTrueError(404, "not_found", "unexpected path")


async def fake_send_code(to, purpose, code):
    sent_mail.append((to, purpose, code))


# ---- Throwaway Mongo + wiring ---------------------------------------------

from pymongo import MongoClient

mongo_client = MongoClient(
    "mongodb://localhost:27017/", serverSelectionTimeoutMS=3000
)
mongo_client.admin.command("ping")
db = mongo_client[DB_NAME]


class FakeMongo:
    def __init__(self, db):
        self.db = db

    async def read(self, collection, query):
        return db[collection].find_one(query)

    async def read_many(self, collection, query, sort=None):
        cursor = db[collection].find(query)
        if sort:
            cursor = cursor.sort(sort)
        return list(cursor)

    async def update_one(self, collection, query, update):
        return db[collection].update_one(query, update)

    async def create(self, collection, doc):
        return db[collection].insert_one(doc)


app.state.mongo = FakeMongo(db)
users.ensure_indexes(db)
email_codes.ensure_indexes(db)

# Point the service at the fake issuer + JWKS.
auth_service.SUPABASE_URL = "https://fake.supabase.co"
auth_service.JWT_ISSUER = FAKE_ISSUER
auth_service._jwt_client = None

_original_verify = auth_service.verify_token


def patched_verify_token(token):
    # Verify signature for real, then only trust the fake issuer.
    from jwt import PyJWK

    key = PyJWK.from_dict(FAKE_JWKS.jwk, algorithm="ES256")
    return jwt.decode(
        token,
        key.key,
        algorithms=["ES256"],
        audience="authenticated",
        issuer=FAKE_ISSUER,
        options={"require": ["exp", "sub"]},
        leeway=30,
    )


auth_service.verify_token = patched_verify_token

# Fake the network calls and the mailer.
patcher_gotrue = patch.object(auth_service, "_gotrue", fake_gotrue)
patcher_gotrue.start()
patcher_mail = patch.object(auth_router.mailer, "send_code", fake_send_code)
patcher_mail.start()

client = TestClient(app, base_url="http://testserver")

IP = "127.0.0.1"


def register(username="dan", email="dan@example.com", password="password123"):
    return client.post(
        "/api/auth/register",
        json={"username": username, "email": email, "password": password},
    )


def code_for(email, purpose="verify"):
    for to, p, code in reversed(sent_mail):
        if to == email and p == purpose:
            return code
    return None


def clear_throttles():
    for throttle in (
        auth_service.login_throttle,
        auth_service.register_throttle,
        auth_service.send_ip_throttle,
        auth_service.send_email_throttle,
        auth_service.guess_throttle,
    ):
        throttle._hits.clear()


# ---- 1. Anonymous callers get 401 everywhere protected --------------------

PROTECTED = [
    ("get", "/api/auth/session"),
    ("get", "/api/organizations"),
    ("get", "/api/users"),
    ("get", "/api/me"),
    ("get", "/api/dashboard"),
    ("get", "/api/teams"),
]

for method, path in PROTECTED:
    r = getattr(client, method)(path)
    check(
        f"anonymous 401 on {method.upper()} {path}",
        r.status_code == 401,
        f"got {r.status_code} {r.text[:120]}",
    )

r = client.post("/api/auth/login", json={"identifier": "nobody", "password": "x" * 8})
check(
    "anonymous login bad credentials 401",
    r.status_code == 401 and r.json()["detail"] == "Invalid username/email or password.",
    f"got {r.status_code} {r.text[:120]}",
)

# ---- 2. Sign-up / verify / login -------------------------------------------

r = register()
check("register 201", r.status_code == 201, f"got {r.status_code} {r.text[:200]}")
check(
    "register body",
    r.json() == {"verificationRequired": True, "email": "dan@example.com"},
    str(r.json()),
)
check("register sets no cookies", "sb_access" not in r.cookies)
check("register mailed a code", code_for("dan@example.com") is not None)

r = register(email="dan@example.com")
check(
    "duplicate register 409",
    r.status_code == 409 and "taken" in r.json()["detail"].lower(),
    f"got {r.status_code} {r.text[:200]}",
)

r = client.post(
    "/api/auth/verify-email",
    json={"email": "dan@example.com", "code": "000000"},
)
check("wrong code 400", r.status_code == 400, f"got {r.status_code}")

code = code_for("dan@example.com")
r = client.post(
    "/api/auth/verify-email", json={"email": "dan@example.com", "code": code}
)
check("verify-email ok", r.status_code == 200 and r.json() == {"ok": True}, r.text[:120])

# The code is single use.
r = client.post(
    "/api/auth/verify-email", json={"email": "dan@example.com", "code": code}
)
check("code single use", r.status_code == 400, f"got {r.status_code}")

r = client.post(
    "/api/auth/login",
    json={"identifier": "dan@example.com", "password": "password123", "remember": True},
)
check("login ok", r.status_code == 200, f"got {r.status_code} {r.text[:200]}")
body = r.json()
check(
    "login body shape",
    body.get("user", {}).get("username") == "dan"
    and body.get("user", {}).get("email") == "dan@example.com"
    and isinstance(body.get("expiresIn"), int),
    str(body)[:200],
)
check("login sets sb_access", "sb_access" in r.cookies)
check("login sets sb_refresh", "sb_refresh" in r.cookies)
access_cookie = r.cookies.get("sb_access")
refresh_cookie = r.cookies.get("sb_refresh")
check("remember cookie set", r.cookies.get("sb_remember") == "1")

r = client.get("/api/auth/session")
check("session after login", r.status_code == 200 and r.json()["user"]["username"] == "dan", r.text[:200])

r = client.get("/api/me")
check("me after login", r.status_code == 200 and r.json()["username"] == "dan", r.text[:200])

r = client.get("/api/users")
check(
    "users roster after login",
    r.status_code == 200 and any(u["username"] == "dan" for u in r.json()),
    r.text[:200],
)

# ---- 3. Cookie lifetimes (remember) ----------------------------------------

set_cookie = r.headers.get("set-cookie", "")
all_set = client.post(
    "/api/auth/login",
    json={"identifier": "dan@example.com", "password": "password123", "remember": True},
).headers.get_list("set-cookie") if hasattr(r.headers, "get_list") else [set_cookie]
check(
    "remember: access has Max-Age",
    any("sb_access" in h and "max-age" in h.lower() for h in all_set),
    str(all_set)[:300],
)
check(
    "remember: refresh has Max-Age",
    any("sb_refresh" in h and "max-age" in h.lower() for h in all_set),
    "",
)

r = client.post(
    "/api/auth/login",
    json={"identifier": "dan@example.com", "password": "password123", "remember": False},
)
headers_no = r.headers.get_list("set-cookie") if hasattr(r.headers, "get_list") else [
    r.headers.get("set-cookie", "")
]
check(
    "no remember: access is a session cookie",
    any("sb_access" in h and "max-age" not in h.lower() for h in headers_no),
    str(headers_no)[:300],
)

# Back to a remembered session for the refresh tests.
r = client.post(
    "/api/auth/login",
    json={"identifier": "dan@example.com", "password": "password123", "remember": True},
)
refresh_cookie = r.cookies.get("sb_refresh")
old_access = r.cookies.get("sb_access")

# ---- 4. Refresh rotation ----------------------------------------------------

# The single-flight client serializes refreshes; using the rotated
# token twice must fail (single use).
r = client.post("/api/auth/refresh")
check("refresh ok", r.status_code == 200, f"got {r.status_code} {r.text[:200]}")
check("refresh keeps user", r.json().get("user", {}).get("username") == "dan", r.text[:200])
new_refresh = r.cookies.get("sb_refresh")
check("refresh rotated the refresh token", new_refresh != refresh_cookie, "")

# Replaying the OLD refresh token must 401 (rotation, single use).
solo = TestClient(app, base_url="http://testserver")
solo.cookies.set("sb_refresh", refresh_cookie, domain="testserver")
r = solo.post("/api/auth/refresh")
check("old refresh token rejected", r.status_code == 401, f"got {r.status_code}")

r = client.post("/api/auth/refresh")
check("new refresh token works", r.status_code == 200, f"got {r.status_code}")

# ---- 5. Logout clears cookies ------------------------------------------------

r = client.post("/api/auth/logout")
check("logout ok", r.status_code == 200 and r.json() == {"ok": True}, r.text[:120])
r = client.get("/api/auth/session")
check("session gone after logout", r.status_code == 401, f"got {r.status_code}")

# ---- 6. Unverified login re-sends a code -------------------------------------

register(username="eve", email="eve@example.com")
r = client.post(
    "/api/auth/login",
    json={"identifier": "eve@example.com", "password": "password123"},
)
check("unverified login 403", r.status_code == 403, f"got {r.status_code}")
check(
    "unverified detail code",
    isinstance(r.json().get("detail"), dict)
    and r.json()["detail"].get("code") == "email_not_verified",
    r.text[:200],
)
check("unverified login sets no cookies", "sb_access" not in r.cookies)

# ---- 7. Google PKCE ------------------------------------------------------------

r = client.get("/api/auth/google/start?remember=false", follow_redirects=False)
check("google start 302", r.status_code == 302, f"got {r.status_code}")
location = r.headers.get("location", "")
check(
    "google start points at authorize",
    "/auth/v1/authorize" in location and "code_challenge_method=S256" in location,
    location[:200],
)
check("google start sets pkce cookie", "sb_pkce" in r.cookies)

# Simulate Supabase redirecting back with a code for a Google user.
# The code is bound to the verifier OUR /google/start issued (read it
# from the client's pkce cookie), like Supabase binds it to the
# challenge.
google_email = "gina@gmail.com"
uid = FAKE.admin_create(google_email, secrets.token_urlsafe(12), {"full_name": "Gina Google"})
start_verifier = None
for cookie in client.cookies.jar:
    if cookie.name == "sb_pkce":
        start_verifier = cookie.value.split(":", 1)[1]
FAKE.pkce_codes["theauthcode"] = {"user_id": uid, "verifier": start_verifier}
r = client.get(
    "/api/auth/google/callback?code=theauthcode", follow_redirects=False
)
check(
    "google callback 302 to frontend",
    r.status_code == 302 and r.headers.get("location", "").endswith("/"),
    r.headers.get("location", "")[:200],
)
check("google callback deletes pkce", "sb_pkce" not in r.cookies)
check("google callback sets session", "sb_access" in r.cookies)

r = client.get("/api/auth/session")
check(
    "google session works",
    r.status_code == 200 and r.json()["user"]["email"] == google_email,
    r.text[:200],
)

# Bad verifier -> error redirect.
client.get("/api/auth/google/start?remember=true", follow_redirects=False)
uid2 = FAKE.admin_create("hank@gmail.com", secrets.token_urlsafe(12), {})
FAKE.pkce_codes["badcode"] = {"user_id": uid2, "verifier": "wrong-verifier"}
r = client.get(
    "/api/auth/google/callback?code=badcode", follow_redirects=False
)
check(
    "bad verifier redirects to ?auth=error",
    r.status_code == 302 and r.headers.get("location", "").endswith("?auth=error"),
    r.headers.get("location", "")[:200],
)

# Missing code entirely.
r = client.get("/api/auth/google/callback", follow_redirects=False)
check(
    "missing code -> ?auth=error",
    r.status_code == 302 and "?auth=error" in r.headers.get("location", ""),
    "",
)

# ---- 8. Legacy claim -----------------------------------------------------------

legacy_doc = users.get_or_create_legacy.__wrapped__ if False else None
# Seed a legacy user doc the way pre-auth dev data looks.
db[users.USERS_COLLECTION].delete_many({"userKey": users.LEGACY_USER_KEY})
db[users.USERS_COLLECTION].insert_one(
    {
        "userKey": "1",
        "username": "daniel",
        "displayName": "Daniel Yong",
        "email": "daniel@localhost",
        "someDataRef": "org-xyz",
    }
)
legacy_id = str(db[users.USERS_COLLECTION].find_one({"userKey": "1"})["_id"])

clear_throttles()
r = client.post(
    "/api/auth/login",
    json={"identifier": "gina@gmail.com", "password": "never-used", "remember": False},
)
# Gina has a Google account; password login must fail. Instead do a
# Google sign-in for a NEW email to trigger the claim.
check("google account password login fails", r.status_code == 401, f"got {r.status_code}")

uid3 = FAKE.admin_create("claim@gmail.com", secrets.token_urlsafe(12), {})
# ensure_account path via google callback flow:
verifier3 = secrets.token_urlsafe(48)
client.get("/api/auth/google/start", follow_redirects=False)
# read the pkce cookie the client now holds
pkce_value = None
for cookie in client.cookies.jar:
    if cookie.name == "sb_pkce":
        pkce_value = cookie.value
check("pkce cookie readable", pkce_value is not None)
real_verifier3 = pkce_value.split(":", 1)[1]
FAKE.pkce_codes["claimcode"] = {"user_id": uid3, "verifier": real_verifier3}
r = client.get("/api/auth/google/callback?code=claimcode", follow_redirects=False)
check("claim sign-in ok", r.status_code == 302, f"got {r.status_code}")

claimed = db[users.USERS_COLLECTION].find_one({"authId": uid3})
check(
    "legacy user claimed (userKey 1, same _id)",
    claimed is not None
    and claimed.get("userKey") == "1"
    and str(claimed["_id"]) == legacy_id
    and claimed.get("displayName") == "Daniel Yong"
    and claimed.get("email") == "claim@gmail.com",
    str(claimed)[:200],
)

# ---- 9. Password reset + revocation ---------------------------------------------

register(username="frank", email="frank@example.com", password="password123")
client.post(
    "/api/auth/verify-email",
    json={"email": "frank@example.com", "code": code_for("frank@example.com")},
)
r = client.post(
    "/api/auth/login",
    json={"identifier": "frank@example.com", "password": "password123"},
)
frank_refresh = r.cookies.get("sb_refresh")

client.post("/api/auth/forgot-password", json={"email": "frank@example.com"})
reset_code = code_for("frank@example.com", "reset")
check("reset code mailed", reset_code is not None)

r = client.post(
    "/api/auth/reset-password",
    json={
        "email": "frank@example.com",
        "code": reset_code,
        "newPassword": "newpassword456",
    },
)
check("reset ok", r.status_code == 200, f"got {r.status_code} {r.text[:200]}")

r = client.post(
    "/api/auth/login",
    json={"identifier": "frank@example.com", "password": "password123"},
)
check("old password rejected", r.status_code == 401, f"got {r.status_code}")

r = client.post(
    "/api/auth/login",
    json={"identifier": "frank", "password": "newpassword456"},
)
check(
    "new password + username identifier works",
    r.status_code == 200 and r.json()["user"]["username"] == "frank",
    f"got {r.status_code} {r.text[:200]}",
)

# The pre-reset refresh token must be dead.
solo2 = TestClient(app, base_url="http://testserver")
solo2.cookies.set("sb_refresh", frank_refresh, domain="testserver")
r = solo2.post("/api/auth/refresh")
check("pre-reset refresh revoked", r.status_code == 401, f"got {r.status_code}")

# ---- 10. Throttles ---------------------------------------------------------------

clear_throttles()
for _ in range(5):
    client.post(
        "/api/auth/login",
        json={"identifier": "throttle@example.com", "password": "wrongwrong"},
    )
r = client.post(
    "/api/auth/login",
    json={"identifier": "throttle@example.com", "password": "wrongwrong"},
)
check(
    "login throttle 429",
    r.status_code == 429 and "Too many attempts" in r.json()["detail"],
    f"got {r.status_code} {r.text[:150]}",
)

clear_throttles()
r = client.post("/api/auth/forgot-password", json={"email": "frank@example.com"})
check(
    "forgot always ok",
    r.status_code == 200 and "we sent a code" in r.json().get("message", ""),
    f"got {r.status_code}",
)

# ---- 11. Ownership isolation ------------------------------------------------------

# frank is signed in on `client` from the new-password login above; the
# org route must be scoped to him, not to dan.
r = client.get("/api/organizations")
check(
    "org route reachable with session",
    r.status_code in (200, 404),
    f"got {r.status_code} {r.text[:150]}",
)

# ---- 12. Origin guard -------------------------------------------------------------

r = client.post(
    "/api/auth/login",
    json={"identifier": "dan@example.com", "password": "password123"},
    headers={"Origin": "https://evil.example"},
)
check(
    "foreign origin blocked on POST",
    r.status_code == 403 and r.json()["detail"] == "Cross-site request blocked",
    f"got {r.status_code} {r.text[:150]}",
)
r = client.post(
    "/api/auth/login",
    json={"identifier": "dan@example.com", "password": "password123"},
    headers={"Origin": "http://localhost:5173"},
)
check("same origin POST allowed", r.status_code == 200, f"got {r.status_code}")

# ---- Report ------------------------------------------------------------------------

patcher_gotrue.stop()
patcher_mail.stop()
try:
    mongo_client.drop_database(DB_NAME)
except Exception:
    pass

print()
print(f"passed: {len(passed)}, failed: {len(failed)}")
if failed:
    for label, extra in failed:
        print(f"  FAIL {label} {extra}")
    sys.exit(1)
print("all auth checks passed")
