"""End-to-end check of the Google Drive integration (doc 09) without
touching real Google: OAuth state round-trips, token storage, the
connect/status/disconnect routes, the callback redirects and the
run_for_org error mapping are all exercised with stubbed Flow/fetch.

Run as `uv run python -m scripts.test_drive_flow` from backend/.
"""

from datetime import datetime, timezone

from fastapi.testclient import TestClient

from app.main import app
from app.services import crypto
from app.services.google import drive_tokens, google_connect
from app.services.mongodb.mongodb_ops import MongoService
from scripts._auth_stub import install as install_auth_stub

mongo = MongoService()
mongo.connect()
assert mongo.client is not None, "MongoDB is not available"

db = mongo.db
TEST_KEY = "drive_test_user"
db.user.delete_many({"userKey": TEST_KEY})
db.user.insert_one(
    {"userKey": TEST_KEY, "username": "drive_test", "displayName": "Drive Test"}
)

install_auth_stub(app)

with TestClient(app) as client:
    CK = {"sb_access": TEST_KEY}
    ANON = {}

    # ---- crypto round-trip -------------------------------------------------
    token = crypto.encrypt("secret payload")
    assert crypto.decrypt(token) == "secret payload"
    assert "secret" not in token
    try:
        crypto.decrypt(token[:-4] + "AAAA")
        raise AssertionError("tampered token must raise")
    except crypto.InvalidToken:
        pass

    # ---- authorization_url + state ----------------------------------------
    url, state = google_connect.authorization_url(TEST_KEY)
    assert "accounts.google.com" in url and "state=" in url
    payload = crypto.decrypt(state, ttl=google_connect.STATE_TTL)
    assert TEST_KEY in payload

    # forged / expired state -> callback redirects error
    r = client.get(
        "/api/connect/google/callback",
        params={"code": "c", "state": "forged"},
        follow_redirects=False,
    )
    assert r.status_code == 302 and "googleDrive=error" in r.headers["location"], r.text

    from cryptography.fernet import Fernet

    other_key = Fernet.generate_key().decode()
    from unittest.mock import patch

    with patch("app.services.crypto.TOKEN_ENCRYPTION_KEY", other_key):
        try:
            crypto.decrypt(state, ttl=google_connect.STATE_TTL)
            raise AssertionError("state from another key must raise")
        except crypto.InvalidToken:
            pass

    # ---- finish_authorization with a stubbed flow --------------------------
    class FakeCreds:
        refresh_token = "rt_123"
        token = "at_123"

        def to_json(self):
            return '{"refresh_token": "rt_123", "token": "at_123"}'

    class FakeFlow:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            self.credentials = None

        def fetch_token(self, code):
            self.credentials = FakeCreds()

    captured = {}

    def fake_account_email(creds):
        captured["creds_json"] = creds.to_json()
        return "me@gmail.com"

    with (
        patch.object(google_connect, "_flow", lambda **kw: FakeFlow(**kw)),
        patch.object(google_connect, "account_email", fake_account_email),
    ):
        user_key, creds_json, email = google_connect.finish_authorization(
            "code123", state
        )
    assert user_key == TEST_KEY and email == "me@gmail.com"
    assert "rt_123" in creds_json

    # no refresh token -> ValueError
    class NoRefreshFlow(FakeFlow):
        def fetch_token(self, code):
            self.credentials = type("C", (), {"refresh_token": None, "to_json": lambda s: "{}"})()

    with (
        patch.object(google_connect, "_flow", lambda **kw: NoRefreshFlow(**kw)),
        patch.object(google_connect, "account_email", lambda c: None),
    ):
        try:
            google_connect.finish_authorization("code123", state)
            raise AssertionError("missing refresh token must raise")
        except ValueError:
            pass

    # ---- save_connection + status route ------------------------------------
    drive_tokens.save_connection(db, TEST_KEY, creds_json, email)
    doc = db.user.find_one({"userKey": TEST_KEY})
    assert doc["googleDrive"]["connected"] is True
    assert "rt_123" not in doc["googleDrive"]["tokenEnc"]
    assert doc["googleDrive"]["accountEmail"] == "me@gmail.com"

    status = client.get("/api/users/me/google-drive", cookies=CK).json()
    assert status["connected"] is True and status["accountEmail"] == "me@gmail.com", status
    assert "tokenEnc" not in status

    # anonymous -> 401
    assert client.get("/api/users/me/google-drive", cookies=ANON).status_code == 401

    # ---- run_for_org error mapping -----------------------------------------
    import asyncio
    from types import SimpleNamespace

    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(mongo=mongo)))

    class NeverService:
        def __getattr__(self, name):
            raise AssertionError("no service expected")

    async def run_org(org_id, fn=lambda svc: "ok"):
        return await drive_tokens.run_for_org(request, org_id, fn)

    # bad org id -> DriveNotConnected -> 409 with the doc message
    try:
        asyncio.run(run_org("nope"))
        raise AssertionError("expected 409")
    except Exception as exc:
        detail = getattr(exc, "detail", None) or str(exc)
        assert drive_tokens.DRIVE_NOT_CONNECTED in str(detail), detail

    # org owned by a user without a connection -> same 409
    org = db.organizations.insert_one(
        {"orgName": "Drive Org", "ownerId": TEST_KEY}
    ).inserted_id
    drive_tokens.disconnect(db, TEST_KEY)
    try:
        asyncio.run(run_org(str(org)))
        raise AssertionError("expected 409 for unconnected owner")
    except Exception as exc:
        detail = getattr(exc, "detail", None) or str(exc)
        assert drive_tokens.DRIVE_NOT_CONNECTED in str(detail), detail

    # missing TOKEN_ENCRYPTION_KEY -> 503
    db.user.update_one(
        {"userKey": TEST_KEY},
        {"$set": {"googleDrive": {"connected": True, "tokenEnc": "x"}}},
    )
    drive_tokens._services.pop(TEST_KEY, None)
    with patch.object(crypto, "TOKEN_ENCRYPTION_KEY", None):
        # decrypt() raises RuntimeError before any Drive call
        try:
            asyncio.run(run_org(str(org)))
            raise AssertionError("expected 503 for missing key")
        except Exception as exc:
            detail = getattr(exc, "detail", None) or str(exc)
            assert "TOKEN_ENCRYPTION_KEY" in str(detail), detail

    # ---- callback success path ----------------------------------------------
    drive_tokens.save_connection(db, TEST_KEY, creds_json, email)

    def fake_finish(code, state_arg):
        return TEST_KEY, creds_json, email

    with (
        patch.object(google_connect, "finish_authorization", fake_finish),
        patch.object(drive_tokens, "save_connection", drive_tokens.save_connection),
    ):
        r = client.get(
            "/api/connect/google/callback",
            params={"code": "c", "state": state},
            follow_redirects=False,
        )
    assert r.status_code == 302 and "googleDrive=connected" in r.headers["location"], r.text

    # error param -> error redirect without touching tokens
    r = client.get(
        "/api/connect/google/callback",
        params={"error": "access_denied", "state": state},
        follow_redirects=False,
    )
    assert "googleDrive=error" in r.headers["location"]

    # ---- disconnect ----------------------------------------------------------
    result = client.delete("/api/users/me/google-drive", cookies=CK)
    assert result.status_code == 200, result.text
    assert result.json() == {
        "connected": False,
        "accountEmail": None,
        "connectedAt": None,
    }
    doc = db.user.find_one({"userKey": TEST_KEY})
    assert doc["googleDrive"] is None
    assert client.get("/api/users/me/google-drive", cookies=CK).json()["connected"] is False

    # ---- cleanup --------------------------------------------------------------
    db.user.delete_many({"userKey": TEST_KEY})
    db.organizations.delete_one({"_id": org})

print("ALL DRIVE FLOW TESTS PASSED")
