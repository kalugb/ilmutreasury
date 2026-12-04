"""Request models for the auth routes (doc 01 §7)."""

import re

from pydantic import BaseModel, ConfigDict, field_validator

EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
USERNAME_RE = re.compile(r"^[a-z0-9_.]{3,30}$")


class _EmailMixin(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str

    @field_validator("email")
    @classmethod
    def _clean_email(cls, value: str) -> str:
        value = value.strip().lower()
        if len(value) > 254 or not EMAIL_PATTERN.match(value):
            raise ValueError("Enter a valid email address.")
        return value


class RegisterRequest(_EmailMixin):
    username: str
    password: str

    @field_validator("username")
    @classmethod
    def _clean_username(cls, value: str) -> str:
        value = value.strip().lower()
        if not USERNAME_RE.fullmatch(value):
            raise ValueError(
                "Username must be 3-30 characters: letters, numbers, dots and underscores."
            )
        return value

    @field_validator("password")
    @classmethod
    def _check_password(cls, value: str) -> str:
        # bcrypt ignores bytes past 72.
        if not (8 <= len(value) <= 72):
            raise ValueError("Password must be 8-72 characters.")
        return value


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    identifier: str
    password: str
    remember: bool = False

    @field_validator("identifier")
    @classmethod
    def _clean_identifier(cls, value: str) -> str:
        value = value.strip().lower()
        if not (1 <= len(value) <= 254):
            raise ValueError("Enter your username or email.")
        return value

    @field_validator("password")
    @classmethod
    def _check_password(cls, value: str) -> str:
        if not (1 <= len(value) <= 72):
            raise ValueError("Enter your password.")
        return value


class ResendCodeRequest(_EmailMixin):
    pass


class ForgotPasswordRequest(_EmailMixin):
    pass


class VerifyEmailRequest(_EmailMixin):
    code: str

    @field_validator("code")
    @classmethod
    def _clean_code(cls, value: str) -> str:
        if not re.fullmatch(r"\s*\d{6}\s*", value):
            raise ValueError("Enter the 6-digit code from the email.")
        return value.strip()


class ResetPasswordRequest(VerifyEmailRequest):
    newPassword: str

    @field_validator("newPassword")
    @classmethod
    def _check_new_password(cls, value: str) -> str:
        if not (8 <= len(value) <= 72):
            raise ValueError("New password must be 8-72 characters.")
        return value
