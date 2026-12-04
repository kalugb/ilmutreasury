"""Cookie-style auth stub for the flow scripts.

The real auth verifies a Supabase ES256 JWT in the `sb_access` cookie
and loads the Mongo profile by `authId`. The scripts don't have GoTrue,
so this installs dependency overrides with the same cookie signature:
the cookie VALUE is the userKey directly, and the "profile" is
synthesized. Requests without the cookie still get a real 401.

Usage in a script:

    from scripts._auth_stub import install  # or scripts._auth_stub when run as -m scripts.x
    install(app)

    client.get("/api/organizations", cookies={"sb_access": "owner_a"})
"""

from fastapi import Cookie, HTTPException, status


def install(app) -> None:
    from app.services import users

    async def fake_user(
        sb_access: str | None = Cookie(default=None, alias="sb_access"),
    ) -> dict:
        if not sb_access:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED, detail="Not signed in"
            )
        return {
            "userKey": sb_access,
            "username": sb_access,
            "displayName": sb_access,
            "email": f"{sb_access}@localhost",
            "emailVerified": True,
            "status": "active",
        }

    async def fake_owner(
        sb_access: str | None = Cookie(default=None, alias="sb_access"),
    ) -> str:
        if not sb_access:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED, detail="Not signed in"
            )
        return sb_access

    app.dependency_overrides[users.get_current_user] = fake_user
    app.dependency_overrides[users.current_owner_id] = fake_owner
