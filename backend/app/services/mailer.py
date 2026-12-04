"""Brevo SMTP relay for the one-time email codes (doc 01 §6).

Mail bodies never reach logs. All five BREVO_SMTP_* variables are
required, otherwise MailNotConfigured.
"""

import smtplib
from email.message import EmailMessage

from fastapi.concurrency import run_in_threadpool

from app.config import _env

_VARS = (
    "BREVO_SMTP_SERVER",
    "BREVO_SMTP_PORT",
    "BREVO_SMTP_LOGIN",
    "BREVO_SMTP_KEY",
    "BREVO_SMTP_SENDER",
)


class MailNotConfigured(Exception):
    pass


def _settings() -> dict[str, str]:
    settings = {}
    missing = []
    for name in _VARS:
        value = _env(name)
        if value:
            settings[name] = value
        else:
            missing.append(name)
    if missing:
        raise MailNotConfigured(f"Missing mail settings: {', '.join(missing)}")
    return settings


def _send(to: str, subject: str, text: str, html: str) -> None:
    settings = _settings()
    message = EmailMessage()
    message["From"] = settings["BREVO_SMTP_SENDER"]
    message["To"] = to
    message["Subject"] = subject
    message.set_content(text)
    message.add_alternative(html, subtype="html")
    with smtplib.SMTP(
        settings["BREVO_SMTP_SERVER"], int(settings["BREVO_SMTP_PORT"]), timeout=15
    ) as server:
        server.starttls()
        server.login(settings["BREVO_SMTP_LOGIN"], settings["BREVO_SMTP_KEY"])
        server.send_message(message)


async def send_mail(to: str, subject: str, text: str, html: str) -> None:
    await run_in_threadpool(_send, to, subject, text, html)


_PURPOSES = {
    "verify": {
        "subject": "Verify your AI Treasurer email",
        "lead": "Use this code to verify your email address",
        "verb": "verify",
    },
    "reset": {
        "subject": "Reset your AI Treasurer password",
        "lead": "Use this code to reset your password",
        "verb": "reset",
    },
}


async def send_code(to: str, purpose: str, code: str) -> None:
    mapping = _PURPOSES[purpose]
    text = (
        f"{mapping['lead']}.\n\n"
        f"Your code is {code}. It expires in 10 minutes and works once.\n\n"
        "If you didn't ask for this, you can ignore this email.\n"
    )
    html = (
        "<div style=\"font-family:Arial,Helvetica,sans-serif;font-size:15px;"
        "line-height:1.6;color:#111\">"
        f"<p>{mapping['lead']}.</p>"
        f"<p style=\"font-size:28px;font-weight:bold;letter-spacing:4px\">{code}</p>"
        "<p>It expires in 10 minutes and works once.</p>"
        "<p>If you didn't ask for this, you can ignore this email.</p>"
        "</div>"
    )
    await send_mail(to, mapping["subject"], text, html)


if __name__ == "__main__":
    import asyncio
    import sys

    if len(sys.argv) != 2:
        print("usage: python -m app.services.mailer you@example.com")
        sys.exit(1)
    asyncio.run(send_code(sys.argv[1], "verify", "123456"))
    print("accepted by Brevo")
