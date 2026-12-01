"""Fernet encryption for Google OAuth tokens at rest.

The key comes from TOKEN_ENCRYPTION_KEY; losing it means every stored
connection becomes undecryptable and every user must reconnect.
"""

from cryptography.fernet import Fernet, InvalidToken

from app.config import TOKEN_ENCRYPTION_KEY

# Re-exported so callers can catch a single exception type.
InvalidToken = InvalidToken


def encryption_ready() -> bool:
    return bool(TOKEN_ENCRYPTION_KEY)


def _fernet() -> Fernet:
    if not TOKEN_ENCRYPTION_KEY:
        raise RuntimeError("TOKEN_ENCRYPTION_KEY is not set")
    return Fernet(TOKEN_ENCRYPTION_KEY.encode())


def encrypt(text: str) -> str:
    return _fernet().encrypt(text.encode()).decode()


def decrypt(token: str, ttl: int | None = None) -> str:
    return _fernet().decrypt(token.encode(), ttl=ttl).decode()
