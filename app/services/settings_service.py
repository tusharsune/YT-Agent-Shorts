import importlib.util
import os
import shutil
import threading
import time
from pathlib import Path
from typing import Dict, Any

from app.services import assembly_service, email_service, trend_service, youtube_service

BASE_DIR = Path(__file__).resolve().parent.parent.parent
VOICE_MD_FILE = BASE_DIR / ".agents" / "youtube" / "voice.md"
ENV_FILE = BASE_DIR / ".env"
SKILLS_DIR = BASE_DIR / ".agents" / "skills"

_TOOLS_CACHE_LOCK = threading.Lock()
_TOOLS_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}
_TOOLS_CACHE_TTL_SEC = 120.0

def get_voice_markdown() -> str:
    if VOICE_MD_FILE.exists():
        return VOICE_MD_FILE.read_text(encoding="utf-8")
    return "# Voice Profile\nNot found"

def save_voice_markdown(content: str) -> bool:
    VOICE_MD_FILE.parent.mkdir(parents=True, exist_ok=True)
    with open(VOICE_MD_FILE, "w", encoding="utf-8") as f:
        f.write(content)
    return True

def _is_real_key(val: str) -> bool:
    cleaned = (val or "").strip()
    if not cleaned or len(cleaned) < 12:
        return False
    low = cleaned.lower()
    return not (low.startswith(("your_", "your-", "paste_", "insert_", "<", "xxx")) or low.endswith("_here"))


def _get_static_tool_probes(force_refresh: bool = False) -> Dict[str, Any]:
    now_mono = time.monotonic()
    if not force_refresh:
        with _TOOLS_CACHE_LOCK:
            cached = _TOOLS_CACHE.get("data")
            if cached is not None and (now_mono - float(_TOOLS_CACHE.get("ts") or 0.0)) < _TOOLS_CACHE_TTL_SEC:
                return dict(cached)

    skills = [s.name for s in SKILLS_DIR.iterdir() if s.is_dir()] if SKILLS_DIR.exists() else []
    ffmpeg_path = assembly_service._find_ffmpeg_exe()
    has_moviepy = importlib.util.find_spec("moviepy") is not None
    has_yt_dlp = bool(shutil.which("yt-dlp") or importlib.util.find_spec("yt_dlp") is not None)
    data = {
        "skills_loaded": skills,
        "ffmpeg_available": bool(ffmpeg_path),
        "moviepy_available": has_moviepy,
        "yt_dlp_available": has_yt_dlp,
    }
    with _TOOLS_CACHE_LOCK:
        _TOOLS_CACHE["ts"] = now_mono
        _TOOLS_CACHE["data"] = dict(data)
    return data


def get_system_status(force_refresh: bool = False) -> Dict[str, Any]:
    email_service._load_env_vars()
    probes = _get_static_tool_probes(force_refresh=force_refresh)
    has_voice = VOICE_MD_FILE.exists()
    has_env = ENV_FILE.exists()
    has_yt_key = _is_real_key(os.environ.get("YOUTUBE_API_KEY", ""))
    has_gemini_key = _is_real_key(os.environ.get("GEMINI_API_KEY", ""))

    try:
        yt_oauth = youtube_service.get_oauth_status(force_refresh=force_refresh)
    except Exception as exc:
        yt_oauth = {"connected": False, "error": str(exc)}

    try:
        yt_cookies = trend_service.get_youtube_cookies_status()
    except Exception:
        yt_cookies = {"configured": False, "cookie_entries": 0, "js_runtime": None}

    return {
        "pipeline_status": "Active v2.0",
        "creator": os.environ.get("STUDIO_USERNAME", "").strip() or "YT Shorts Studio",
        "skills_loaded": probes["skills_loaded"],
        "voice_profile_active": has_voice,
        "env_configured": has_env,
        "ffmpeg_available": probes["ffmpeg_available"],
        "moviepy_available": probes["moviepy_available"],
        "yt_dlp_available": probes["yt_dlp_available"],
        "yt_dlp_cookies": yt_cookies,
        "youtube_api_configured": has_yt_key,
        "gemini_api_configured": has_gemini_key,
        "youtube_oauth": f"Connected: {yt_oauth.get('channel_title') or 'Channel'}" if yt_oauth.get("connected") else "Not connected",
        "youtube_oauth_detail": yt_oauth,
        "gemini_api": "Gemini API Live" if has_gemini_key else "Manual Pro Prompt + Smart Template",
        "version": "2.0.0",
    }
