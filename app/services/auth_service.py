"""
Authentication Service for YT Shorts Studio.
Supports Email OTP verification, hidden Creator Vault login,
HMAC-signed session tokens, and signed email passcode reset links.
"""

import hashlib
import hmac
import html
import os
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Dict, Optional

from app.services import email_service
from app.services.json_store import DATA_LOCK, read_json, write_json_atomic

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / "data"
AUTH_OVERRIDE_FILE = DATA_DIR / "auth_override.json"
ENV_FILE = BASE_DIR / ".env"

_DEFAULT_USER = "Money"
_DEFAULT_PASS = "041124"
_DEFAULT_AUTH_EMAIL = "hellot12345678@gmail.com"
_EPHEMERAL_SECRET = secrets.token_hex(32)

_OTP_LOCK = threading.Lock()
_PENDING_OTP: Dict[str, Any] = {}
_OTP_TTL_SEC = 600
_OTP_COOLDOWN_SEC = 25
_OTP_MAX_ATTEMPTS = 5

_RESET_LOCK = threading.Lock()
_USED_RESET_NONCES: set[str] = set()
_RESET_TTL_SEC = 1200


def get_authorized_email() -> str:
    email_service._load_env_vars()
    configured = (
        os.environ.get("STUDIO_AUTH_EMAIL", "").strip()
        or os.environ.get("NOTIFY_EMAIL", "").strip()
        or _DEFAULT_AUTH_EMAIL
    )
    return configured


def _configured_credentials() -> tuple[str, str]:
    email_service._load_env_vars()
    user = os.environ.get("STUDIO_USERNAME", "").strip() or _DEFAULT_USER
    pw = ""
    with DATA_LOCK:
        override = read_json(AUTH_OVERRIDE_FILE, {})
        if isinstance(override, dict):
            pw = str(override.get("password") or "").strip()
    if not pw:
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


def _build_login_success(username: str) -> Dict[str, Any]:
    channel_name = os.environ.get("CHANNEL_NAME", "").strip() or "YT Shorts Studio"
    return {
        "status": "success",
        "token": create_session_token(username),
        "user": {
            "name": username,
            "username": username,
            "role": "Executive Producer",
            "channel": channel_name,
        },
    }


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

    return _build_login_success(valid_user)


def request_login_otp(email_input: str) -> Dict[str, Any]:
    norm_email = (email_input or "").strip().lower()
    if not norm_email or "@" not in norm_email:
        return {"error": "Please enter a valid email address."}

    auth_email = get_authorized_email()
    if not hmac.compare_digest(norm_email, auth_email.lower()):
        return {"error": "Access denied. Email is not registered for YT Shorts Studio."}

    now = time.time()
    with _OTP_LOCK:
        prev = _PENDING_OTP.get(norm_email)
        if prev and (now - float(prev.get("sent_at", 0))) < _OTP_COOLDOWN_SEC:
            wait_sec = max(1, int(_OTP_COOLDOWN_SEC - (now - float(prev.get("sent_at", 0)))))
            return {"error": f"OTP already sent. Please wait {wait_sec}s before requesting a new code."}

        otp_code = f"{secrets.randbelow(1000000):06d}"
        otp_hash = hmac.new(_signing_secret(), f"{norm_email}:{otp_code}".encode("utf-8"), hashlib.sha256).hexdigest()
        _PENDING_OTP[norm_email] = {
            "hash": otp_hash,
            "exp": now + _OTP_TTL_SEC,
            "sent_at": now,
            "attempts": 0,
        }

    html_body = f"""
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#e8fef5;padding:24px;">
      <div style="max-width:520px;margin:0 auto;background:#ffffff;border:2px solid #0c1f19;border-radius:8px;padding:24px;">
        <h2 style="margin:0 0 8px;color:#0c1f19;">YT Shorts Studio — Login OTP</h2>
        <p style="margin:0 0 18px;color:#3c4947;font-size:14px;">Use this one-time verification code to unlock your studio session. Valid for 10 minutes.</p>
        <div style="background:#f1f4f2;border:1.5px dashed #1b2e28;border-radius:8px;padding:16px;text-align:center;font-size:30px;font-weight:800;letter-spacing:8px;color:#1b2e28;">
          {otp_code}
        </div>
        <p style="margin:18px 0 0;color:#6c7a77;font-size:12px;">If you did not request this OTP, you can ignore this email.</p>
      </div>
    </div>
    """
    text_body = f"YT Shorts Studio Login OTP: {otp_code} (valid for 10 minutes)."
    send_res = email_service.send_notification_email(
        subject=f"YT Shorts Login OTP: {otp_code}",
        html_content=html_body,
        text_content=text_body,
        to_email=auth_email,
    )
    if send_res.get("status") != "success":
        with _OTP_LOCK:
            _PENDING_OTP.pop(norm_email, None)
        return {"error": send_res.get("message") or "Failed to dispatch OTP email."}

    return {
        "status": "success",
        "message": "6-digit OTP sent to your registered email.",
        "expires_in_sec": _OTP_TTL_SEC,
    }


def verify_login_otp(email_input: str, otp_code: str) -> Dict[str, Any]:
    norm_email = (email_input or "").strip().lower()
    clean_otp = re.sub(r"\s+", "", (otp_code or "").strip())

    if not norm_email or not clean_otp:
        return {"error": "Email and 6-digit OTP are required."}

    auth_email = get_authorized_email()
    if not hmac.compare_digest(norm_email, auth_email.lower()):
        return {"error": "Access denied. Email is not registered for YT Shorts Studio."}

    now = time.time()
    with _OTP_LOCK:
        entry = _PENDING_OTP.get(norm_email)
        if not entry:
            return {"error": "No active OTP found. Click Send OTP first."}
        if now > float(entry.get("exp", 0)):
            _PENDING_OTP.pop(norm_email, None)
            return {"error": "OTP expired. Please request a fresh code."}

        attempts = int(entry.get("attempts", 0)) + 1
        entry["attempts"] = attempts
        candidate_hash = hmac.new(_signing_secret(), f"{norm_email}:{clean_otp}".encode("utf-8"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(candidate_hash, entry["hash"]):
            if attempts >= _OTP_MAX_ATTEMPTS:
                _PENDING_OTP.pop(norm_email, None)
                return {"error": "Too many wrong OTP attempts. Request a new code."}
            return {"error": "Invalid OTP code. Please check your email and try again."}

        _PENDING_OTP.pop(norm_email, None)

    valid_user, _ = _configured_credentials()
    return _build_login_success(valid_user)


def create_reset_token(ttl_seconds: int = _RESET_TTL_SEC) -> str:
    exp = int(time.time()) + ttl_seconds
    nonce = secrets.token_urlsafe(12)
    payload = f"reset:{exp}:{nonce}"
    sig = hmac.new(_signing_secret(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def verify_reset_token(token: Optional[str]) -> Optional[str]:
    if not token or token.count(":") != 3:
        return None
    prefix, exp_str, nonce, sig = token.split(":", 3)
    if prefix != "reset" or not nonce:
        return None
    try:
        if int(exp_str) < int(time.time()):
            return None
    except ValueError:
        return None
    with _RESET_LOCK:
        if nonce in _USED_RESET_NONCES:
            return None
    expected_sig = hmac.new(_signing_secret(), f"{prefix}:{exp_str}:{nonce}".encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        return None
    return nonce


def request_password_reset_link(base_url: str) -> Dict[str, Any]:
    auth_email = get_authorized_email()
    token = create_reset_token()
    clean_base = (base_url or "").strip().rstrip("/")
    reset_url = f"{clean_base}/?reset_token={token}" if clean_base else f"/?reset_token={token}"
    safe_url = html.escape(reset_url, quote=True)

    html_body = f"""
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#e8fef5;padding:24px;">
      <div style="max-width:540px;margin:0 auto;background:#ffffff;border:2px solid #0c1f19;border-radius:8px;padding:24px;">
        <h2 style="margin:0 0 8px;color:#0c1f19;">Update Creator Vault Passcode</h2>
        <p style="margin:0 0 18px;color:#3c4947;font-size:14px;">
          Click the button below to set a new Creator Vault passcode for YT Shorts Studio. This link stays valid for 20 minutes.
        </p>
        <p style="margin:20px 0;">
          <a href="{safe_url}" style="display:inline-block;background:#1b2e28;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:6px;">
            Update Passcode
          </a>
        </p>
        <p style="margin:12px 0 0;color:#6c7a77;font-size:12px;word-break:break-all;">
          Or paste this link into your browser:<br/>{safe_url}
        </p>
      </div>
    </div>
    """
    text_body = f"Update your YT Shorts Creator Vault passcode (valid 20 minutes): {reset_url}"
    send_res = email_service.send_notification_email(
        subject="YT Shorts — Update Creator Vault Passcode Link",
        html_content=html_body,
        text_content=text_body,
        to_email=auth_email,
    )
    if send_res.get("status") != "success":
        return {"error": send_res.get("message") or "Could not send passcode reset email."}

    return {
        "status": "success",
        "message": "Passcode update link sent to your registered email.",
    }


def _sync_env_password(new_password: str) -> None:
    """Update STUDIO_PASSWORD in local .env if present (safe no-op in cloud containers)."""
    if not ENV_FILE.exists():
        return
    try:
        lines = ENV_FILE.read_text(encoding="utf-8").splitlines()
        replaced = False
        updated_lines = []
        for line in lines:
            if line.strip().startswith("STUDIO_PASSWORD="):
                updated_lines.append(f"STUDIO_PASSWORD={new_password}")
                replaced = True
            else:
                updated_lines.append(line)
        if not replaced:
            updated_lines.insert(0, f"STUDIO_PASSWORD={new_password}")
        ENV_FILE.write_text("\n".join(updated_lines) + "\n", encoding="utf-8")
    except OSError:
        pass


def complete_password_reset(token: str, new_password: str) -> Dict[str, Any]:
    nonce = verify_reset_token(token)
    if not nonce:
        return {"error": "Reset link is invalid or expired. Please request a fresh reset link."}

    clean_pw = (new_password or "").strip()
    if len(clean_pw) < 4:
        return {"error": "New passcode must be at least 4 characters."}
    if "\n" in clean_pw or "\r" in clean_pw:
        return {"error": "New passcode contains invalid characters."}

    with DATA_LOCK:
        write_json_atomic(
            AUTH_OVERRIDE_FILE,
            {
                "password": clean_pw,
                "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            },
        )
        os.environ["STUDIO_PASSWORD"] = clean_pw
        _sync_env_password(clean_pw)

    with _RESET_LOCK:
        _USED_RESET_NONCES.add(nonce)

    return {"status": "success", "message": "Creator Vault passcode updated! You can unlock now."}


def get_password_hint() -> Dict[str, str]:
    return {
        "hint": "Private vault credentials required.",
        "message": "Private vault: enter your configured studio credentials.",
    }
