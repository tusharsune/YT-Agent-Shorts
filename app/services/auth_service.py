"""
Authentication Service for YT Shorts Studio.
Supports environment-configured credentials and HMAC-signed session tokens.
"""

import hashlib
import hmac
import os
import secrets
import time
from typing import Any, Dict, Optional

from app.services import email_service

_DEFAULT_USER = "Money"
_DEFAULT_PASS = "241104"
_EPHEMERAL_SECRET = secrets.token_hex(32)


def _configured_credentials() -> tuple[str, str]:
    email_service._load_env_vars()
    user = os.environ.get("STUDIO_USERNAME", "").strip() or _DEFAULT_USER
    pw = os.environ.get("STUDIO_PASSWORD", "").strip() or _DEFAULT_PASS
    return user, pw


def _signing_secret() -> bytes:
    email_service._load_env_vars()
    raw = os.environ.get("STUDIO_SESSION_SECRET", "").strip()
    if raw:
        return raw.encode("utf-8")
    user, pw = _configured_credentials()
    seed = f"{user}:{pw}:{_EPHEMERAL_SECRET}"
    return hashlib.sha256(seed.encode("utf-8")).digest()


def create_session_token(username: str, ttl_seconds: int = 7 * 86400) -> str:
    exp = int(time.time()) + ttl_seconds
    payload = f"{username}:{exp}"
    sig = hmac.new(_signing_secret(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def verify_session_token(token: Optional[str]) -> Optional[str]:
    if not token or token.count(":") != 2:
        return None
    username, exp_str, sig = token.split(":", 2)
    try:
        if int(exp_str) < int(time.time()):
            return None
    except ValueError:
        return None
    expected_sig = hmac.new(_signing_secret(), f"{username}:{exp_str}".encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        return None
    return username


def verify_credentials(username: str, password: str) -> Dict[str, Any]:
    norm_user = (username or "").strip()
    norm_pass = (password or "").strip()

    if not norm_user or not norm_pass:
        return {"error": "Both username and passcode are required."}

    valid_user, valid_pass = _configured_credentials()

    if not hmac.compare_digest(norm_user.lower(), valid_user.lower()):
        return {"error": "Access denied. Invalid studio username."}

    if not hmac.compare_digest(norm_pass, valid_pass):
        return {"error": "Access denied. Incorrect passcode."}

    channel_name = os.environ.get("CHANNEL_NAME", "").strip() or "YT Shorts Studio"
    return {
        "status": "success",
        "token": create_session_token(valid_user),
        "user": {
            "name": valid_user,
            "username": valid_user,
            "role": "Executive Producer",
            "channel": channel_name,
        },
    }


def get_password_hint() -> Dict[str, str]:
    return {
        "hint": "Private vault credentials required.",
        "message": "Private vault: enter your configured studio credentials.",
    }
