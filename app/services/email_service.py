import html
import os
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from pathlib import Path
from typing import Any, Dict, Optional

BASE_DIR = Path(__file__).resolve().parent.parent.parent
ENV_FILE = BASE_DIR / ".env"


def _parse_smtp_port(raw_val: Optional[str], default: int = 587) -> int:
    try:
        port = int(str(raw_val or "").strip() or default)
        return port if 1 <= port <= 65535 else default
    except (TypeError, ValueError):
        return default


def _load_env_vars():
    """Populate missing os.environ entries from .env without overriding injected runtime env vars."""
    if not ENV_FILE.exists():
        return
    try:
        from dotenv import load_dotenv
        load_dotenv(ENV_FILE, override=False)
        return
    except Exception:
        pass

    with open(ENV_FILE, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
                v = v[1:-1]
            if k:
                os.environ.setdefault(k, v)


def get_email_notification_status() -> Dict[str, Any]:
    """Returns SMTP notification configuration status with sensitive credentials masked."""
    _load_env_vars()
    email_user = os.environ.get("NOTIFY_EMAIL", "").strip()
    has_pass = bool(os.environ.get("NOTIFY_EMAIL_APP_PASSWORD", "").strip())

    masked_email = ""
    if email_user and "@" in email_user:
        user_part, domain_part = email_user.split("@", 1)
        if len(user_part) > 3:
            masked_email = f"{user_part[:2]}***{user_part[-1]}@{domain_part}"
        else:
            masked_email = f"***@{domain_part}"

    return {
        "configured": bool(email_user and has_pass),
        "smtp_server": os.environ.get("SMTP_SERVER", "smtp.gmail.com").strip() or "smtp.gmail.com",
        "smtp_port": _parse_smtp_port(os.environ.get("SMTP_PORT"), 587),
        "configured_email_masked": masked_email,
        "provider": "Gmail SMTP",
    }


def _wrap_html_email(plain_text: str) -> str:
    safe_body = html.escape(plain_text or "")
    return f"""
        <html>
        <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #e8fef5; padding: 24px; margin: 0;">
            <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border: 2px solid #0c1f19; border-radius: 8px; box-shadow: 4px 4px 0px #0c1f19; padding: 24px;">
                <div style="border-bottom: 2px solid #bbcac6; padding-bottom: 12px; margin-bottom: 16px;">
                    <h2 style="margin: 0; color: #0c1f19; font-size: 20px;">YT Shorts Studio</h2>
                    <span style="font-size: 12px; color: #006a60; font-weight: bold;">Pipeline Notification</span>
                </div>
                <div style="font-size: 14px; color: #0c1f19; line-height: 1.6; white-space: pre-wrap;">{safe_body}</div>
                <div style="margin-top: 20px; padding-top: 12px; border-top: 1px solid #bbcac6; font-size: 11px; color: #6c7a77;">
                    Automated notification dispatched via Gmail SMTP.
                </div>
            </div>
        </body>
        </html>
        """


def send_notification(
    subject: str,
    message: str,
    html_body: Optional[str] = None,
    to_email: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Send an email notification using Gmail SMTP, authenticating with
    NOTIFY_EMAIL and NOTIFY_EMAIL_APP_PASSWORD.
    """
    _load_env_vars()
    email_user = os.environ.get("NOTIFY_EMAIL", "").strip()
    email_pass = os.environ.get("NOTIFY_EMAIL_APP_PASSWORD", "").strip()
    recipient = (to_email or "").strip() or email_user
    smtp_server = os.environ.get("SMTP_SERVER", "smtp.gmail.com").strip() or "smtp.gmail.com"
    smtp_port = _parse_smtp_port(os.environ.get("SMTP_PORT"), 587)

    if not email_user or not email_pass:
        return {
            "status": "error",
            "message": "NOTIFY_EMAIL or NOTIFY_EMAIL_APP_PASSWORD is not configured in .env",
        }

    clean_pass = email_pass.replace(" ", "").strip()
    plain_text = message or ""
    rendered_html = html_body if (html_body and html_body.strip()) else _wrap_html_email(plain_text)

    try:
        msg = MIMEMultipart("alternative")
        msg["Subject"] = subject
        msg["From"] = f"YT Shorts <{email_user}>"
        msg["To"] = recipient

        msg.attach(MIMEText(plain_text, "plain", "utf-8"))
        msg.attach(MIMEText(rendered_html, "html", "utf-8"))

        with smtplib.SMTP(smtp_server, smtp_port, timeout=15) as server:
            server.ehlo()
            server.starttls()
            server.ehlo()
            server.login(email_user, clean_pass)
            server.sendmail(email_user, [recipient], msg.as_string())

        return {
            "status": "success",
            "message": "Notification email delivered successfully!",
        }
    except smtplib.SMTPAuthenticationError:
        return {
            "status": "error",
            "message": "Gmail SMTP Authentication failed (535 Bad Credentials). Please ensure 2-Step Verification is enabled and verify your 16-character App Password at https://myaccount.google.com/apppasswords",
        }
    except smtplib.SMTPServerDisconnected:
        return {
            "status": "error",
            "message": "Gmail SMTP disconnected during authentication (Bad Credentials or connection reset). Please check your 16-character App Password in .env",
        }
    except Exception as e:
        return {
            "status": "error",
            "message": f"SMTP delivery failed: {str(e)}",
        }


def send_notification_email(
    subject: str,
    html_content: str,
    text_content: Optional[str] = None,
    to_email: Optional[str] = None,
) -> Dict[str, Any]:
    """Send an SMTP notification email preserving both plain-text and HTML parts."""
    return send_notification(subject, text_content or html_content, html_body=html_content, to_email=to_email)


def send_test_notification() -> Dict[str, Any]:
    """Dispatch a test notification to verify SMTP credentials."""
    subject = "YT Shorts — SMTP Notification Test"
    html_body = """
    <div style="font-family: Arial, sans-serif; background-color: #e8fef5; padding: 24px; border-radius: 8px;">
        <h2 style="color: #0c1f19; margin-top: 0;">YT Shorts Studio</h2>
        <p style="color: #3c4947; font-size: 14px;">
            Your SMTP email notification dispatcher is working smoothly.
        </p>
        <div style="background-color: #ffffff; padding: 16px; border: 1px solid #bbcac6; border-radius: 6px;">
            <strong style="color: #006a60;">Status:</strong> Connected &amp; Verified<br/>
            <strong style="color: #006a60;">Provider:</strong> Gmail SMTP (TLS 587)<br/>
            <strong style="color: #006a60;">Pipeline:</strong> Real-time alerts for prompt extractions, zip media fulfillment, and video assembly renders.
        </div>
        <p style="color: #6c7a77; font-size: 12px; margin-top: 16px;">
            This email was sent from your local YT Shorts Studio server.
        </p>
    </div>
    """
    return send_notification_email(subject, html_body, text_content="YT Shorts: SMTP Notification Test Succeeded!")
