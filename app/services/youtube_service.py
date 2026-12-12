import importlib.util
import json
import os
import re
import secrets
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from app.services import assembly_service, email_service, episode_service
from app.services.json_store import DATA_LOCK, read_json, write_json_atomic

os.environ.setdefault("OAUTHLIB_RELAX_TOKEN_SCOPE", "1")

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / "data"
EPISODES_FILE = DATA_DIR / "episodes.json"
PUBLISH_LOG_FILE = DATA_DIR / "publish_log.json"
TOKEN_FILE = DATA_DIR / "youtube_token.json"

SCOPES = [
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube.readonly",
    "https://www.googleapis.com/auth/yt-analytics.readonly",
]

# In-memory OAuth CSRF + PKCE verifier cache keyed by random state token (with TTL pruning)
_OAUTH_STATE_LOCK = threading.Lock()
_OAUTH_PENDING_STATES: Dict[str, Dict[str, Any]] = {}
_OAUTH_STATE_TTL_SEC = 900

# Short-TTL cache for OAuth channel metadata so switching tabs doesn't block on googleapis.com
_OAUTH_STATUS_LOCK = threading.Lock()
_OAUTH_STATUS_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}
_OAUTH_STATUS_TTL_SEC = 120.0
_EXPLICITLY_DISCONNECTED = False
_CLOUD_SECRETS_DIR = Path("/etc/secrets")

_CRON_LOCK = threading.Lock()
_CRON_RETRY_COOLDOWN_SEC = 600
_CRON_STATE: Dict[str, Any] = {
    "last_run_at": None,
    "last_summary": "Cron active (checks every 60s)",
    "last_uploaded": [],
    "last_errors": [],
}


def _invalidate_oauth_status_cache() -> None:
    with _OAUTH_STATUS_LOCK:
        _OAUTH_STATUS_CACHE["ts"] = 0.0
        _OAUTH_STATUS_CACHE["data"] = None


def _seed_json_secret_file(target_path: Path, env_var: str, fallback_secret_name: str, required_keys: Optional[tuple[str, ...]] = None) -> None:
    """Seed a local JSON secret file from a cloud env var or Render /etc/secrets mount when missing."""
    if target_path.exists():
        return
    email_service._load_env_vars()
    raw = os.environ.get(env_var, "").strip()
    if not raw:
        cloud_file = _CLOUD_SECRETS_DIR / fallback_secret_name
        if cloud_file.exists():
            try:
                raw = cloud_file.read_text(encoding="utf-8").strip()
            except OSError:
                return
    if not raw:
        return
    try:
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            return
        if required_keys and not any(k in parsed for k in required_keys):
            return
        target_path.parent.mkdir(parents=True, exist_ok=True)
        target_path.write_text(json.dumps(parsed), encoding="utf-8")
    except Exception:
        pass


def _packages_available() -> bool:
    return (
        importlib.util.find_spec("google_auth_oauthlib") is not None
        and importlib.util.find_spec("googleapiclient") is not None
        and importlib.util.find_spec("google.auth.transport.requests") is not None
    )


def get_client_secrets_path() -> Path:
    email_service._load_env_vars()
    configured = os.environ.get("YOUTUBE_CLIENT_SECRETS_FILE", "client_secrets.json").strip() or "client_secrets.json"
    p = Path(configured)
    resolved = p if p.is_absolute() else (BASE_DIR / p)
    if not resolved.exists():
        _seed_json_secret_file(resolved, "YOUTUBE_CLIENT_SECRETS_JSON", resolved.name, ("web", "installed"))
    if not resolved.exists():
        cloud_candidate = _CLOUD_SECRETS_DIR / resolved.name
        if cloud_candidate.exists():
            return cloud_candidate
    return resolved


def _detect_client_type(secrets_path: Path) -> Optional[str]:
    if not secrets_path.exists():
        return None
    try:
        raw = json.loads(secrets_path.read_text(encoding="utf-8"))
        if "web" in raw:
            return "web"
        if "installed" in raw:
            return "installed"
    except Exception:
        pass
    return None


def save_client_secrets_bytes(raw_bytes: bytes) -> Dict[str, Any]:
    try:
        parsed = json.loads(raw_bytes.decode("utf-8"))
    except Exception as e:
        raise ValueError(f"Invalid JSON file: {e}")

    if not isinstance(parsed, dict) or ("web" not in parsed and "installed" not in parsed):
        raise ValueError("Not a valid Google OAuth client_secrets.json (missing 'web' or 'installed' credentials block).")

    dest = get_client_secrets_path()
    if dest.parent == _CLOUD_SECRETS_DIR:
        dest = BASE_DIR / dest.name
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(raw_bytes)
    _invalidate_oauth_status_cache()
    return {"status": "success", "client_type": "web" if "web" in parsed else "installed", "path": dest.name}


def _load_valid_credentials():
    if not _packages_available():
        return None
    if not TOKEN_FILE.exists() and not _EXPLICITLY_DISCONNECTED:
        _seed_json_secret_file(TOKEN_FILE, "YOUTUBE_TOKEN_JSON", TOKEN_FILE.name)
    if not TOKEN_FILE.exists():
        return None
    from google.auth.transport.requests import Request
    from google.oauth2.credentials import Credentials

    try:
        creds = Credentials.from_authorized_user_file(str(TOKEN_FILE), SCOPES)
    except Exception:
        return None

    if creds and creds.expired and creds.refresh_token:
        try:
            creds.refresh(Request())
            TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
            TOKEN_FILE.write_text(creds.to_json(), encoding="utf-8")
        except Exception:
            return None

    if creds and creds.valid:
        return creds
    return None


def get_oauth_status(force_refresh: bool = False) -> Dict[str, Any]:
    import time
    now_mono = time.monotonic()
    if not force_refresh:
        with _OAUTH_STATUS_LOCK:
            cached = _OAUTH_STATUS_CACHE.get("data")
            if cached is not None and (now_mono - float(_OAUTH_STATUS_CACHE.get("ts") or 0.0)) < _OAUTH_STATUS_TTL_SEC:
                return dict(cached)

    secrets_path = get_client_secrets_path()
    client_type = _detect_client_type(secrets_path)
    pkgs_ok = _packages_available()

    result: Dict[str, Any] = {
        "packages_installed": pkgs_ok,
        "client_secrets_exists": bool(client_type),
        "client_secrets_filename": secrets_path.name,
        "client_type": client_type,
        "connected": False,
        "channel_title": None,
        "channel_id": None,
        "subscriber_count": None,
        "error": None,
    }

    if not pkgs_ok:
        result["error"] = "Install google-api-python-client & google-auth-oauthlib"
        with _OAUTH_STATUS_LOCK:
            _OAUTH_STATUS_CACHE["ts"] = now_mono
            _OAUTH_STATUS_CACHE["data"] = dict(result)
        return result

    creds = _load_valid_credentials()
    if not creds:
        with _OAUTH_STATUS_LOCK:
            _OAUTH_STATUS_CACHE["ts"] = now_mono
            _OAUTH_STATUS_CACHE["data"] = dict(result)
        return result

    result["connected"] = True
    try:
        from googleapiclient.discovery import build
        yt = build("youtube", "v3", credentials=creds, cache_discovery=False)
        resp = yt.channels().list(part="snippet,statistics", mine=True).execute()
        items = resp.get("items", [])
        if items:
            ch = items[0]
            result["channel_id"] = ch.get("id")
            result["channel_title"] = ch.get("snippet", {}).get("title")
            result["subscriber_count"] = ch.get("statistics", {}).get("subscriberCount")
    except Exception as e:
        result["error"] = f"Connected, channel lookup warning: {str(e)[:120]}"

    with _OAUTH_STATUS_LOCK:
        _OAUTH_STATUS_CACHE["ts"] = now_mono
        _OAUTH_STATUS_CACHE["data"] = dict(result)
    return result


def build_auth_url(callback_uri: str) -> str:
    if not _packages_available():
        raise RuntimeError("Google OAuth libraries missing. Run: pip install google-api-python-client google-auth-oauthlib")

    secrets_path = get_client_secrets_path()
    client_type = _detect_client_type(secrets_path)
    if not client_type:
        raise ValueError(
            f"{secrets_path.name} not found or invalid. Download your OAuth 2.0 Client JSON from Google Cloud Console first."
        )

    from google_auth_oauthlib.flow import Flow

    state_token = secrets.token_urlsafe(24)
    flow = Flow.from_client_secrets_file(str(secrets_path), scopes=SCOPES, redirect_uri=callback_uri)
    auth_url, _ = flow.authorization_url(
        access_type="offline",
        include_granted_scopes="true",
        prompt="consent",
        state=state_token,
    )
    now_ts = datetime.now(timezone.utc).timestamp()
    with _OAUTH_STATE_LOCK:
        stale = [k for k, v in _OAUTH_PENDING_STATES.items() if now_ts - float(v.get("created_at", 0)) > _OAUTH_STATE_TTL_SEC]
        for k in stale:
            _OAUTH_PENDING_STATES.pop(k, None)
        _OAUTH_PENDING_STATES[state_token] = {
            "redirect_uri": callback_uri,
            "code_verifier": getattr(flow, "code_verifier", None),
            "created_at": now_ts,
        }
    return auth_url


def complete_oauth_callback(state_token: str, code: str) -> Dict[str, Any]:
    if not code or not code.strip():
        raise ValueError("Missing authorization code from Google sign-in callback.")

    now_ts = datetime.now(timezone.utc).timestamp()
    with _OAUTH_STATE_LOCK:
        entry = _OAUTH_PENDING_STATES.pop(state_token, None) if state_token else None
    if not entry or (now_ts - float(entry.get("created_at", 0))) > _OAUTH_STATE_TTL_SEC:
        raise ValueError("Invalid or expired OAuth state. Start connecting from Settings again.")
    secrets_path = get_client_secrets_path()
    from google_auth_oauthlib.flow import Flow

    flow = Flow.from_client_secrets_file(
        str(secrets_path),
        scopes=SCOPES,
        redirect_uri=entry["redirect_uri"],
    )
    if entry.get("code_verifier"):
        flow.code_verifier = entry["code_verifier"]
    flow.fetch_token(code=code)

    global _EXPLICITLY_DISCONNECTED
    creds = flow.credentials
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    TOKEN_FILE.write_text(creds.to_json(), encoding="utf-8")
    _EXPLICITLY_DISCONNECTED = False
    _invalidate_oauth_status_cache()
    return get_oauth_status(force_refresh=True)


def extract_youtube_video_id(url_or_id: str) -> Optional[str]:
    raw = (url_or_id or "").strip()
    if not raw:
        return None
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", raw):
        return raw
    for pat in (
        r"youtube\.com/shorts/([A-Za-z0-9_-]{11})",
        r"[?&]v=([A-Za-z0-9_-]{11})",
        r"youtu\.be/([A-Za-z0-9_-]{11})",
        r"youtube\.com/embed/([A-Za-z0-9_-]{11})",
    ):
        m = re.search(pat, raw, re.I)
        if m:
            return m.group(1)
    return None


def _format_count_display(val: Any) -> str:
    try:
        num = int(val)
        return f"{num:,}"
    except (TypeError, ValueError):
        return str(val or "0")


def refresh_publish_log_stats() -> List[Dict[str, Any]]:
    """Sync live YouTube views, likes, comments & Watch % into data/publish_log.json."""
    with DATA_LOCK:
        logs = read_json(PUBLISH_LOG_FILE, [])
        if not isinstance(logs, list):
            return []

    if not logs:
        return []

    vid_ids: List[str] = []
    for row in logs:
        vid = row.get("video_id") or extract_youtube_video_id(row.get("url") or "")
        if vid:
            row["video_id"] = vid
            if vid not in vid_ids:
                vid_ids.append(vid)

    if not vid_ids:
        return logs

    email_service._load_env_vars()
    creds = _load_valid_credentials()
    raw_yt_key = os.environ.get("YOUTUBE_API_KEY", "").strip()
    has_real_key = bool(raw_yt_key and len(raw_yt_key) >= 12 and not raw_yt_key.lower().startswith(("your_", "paste_")))

    stats_by_id: Dict[str, Dict[str, Any]] = {}
    analytics_by_id: Dict[str, Dict[str, Any]] = {}

    if _packages_available() and (creds or has_real_key):
        try:
            from googleapiclient.discovery import build
            yt = (
                build("youtube", "v3", credentials=creds, cache_discovery=False)
                if creds
                else build("youtube", "v3", developerKey=raw_yt_key, cache_discovery=False)
            )
            for i in range(0, len(vid_ids), 50):
                chunk = vid_ids[i:i + 50]
                resp = yt.videos().list(part="statistics", id=",".join(chunk)).execute()
                for item in resp.get("items", []):
                    vid = item.get("id")
                    if vid:
                        stats_by_id[vid] = item.get("statistics", {})
        except Exception:
            pass

        if creds:
            try:
                from googleapiclient.discovery import build
                yta = build("youtubeAnalytics", "v2", credentials=creds, cache_discovery=False)
                today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
                rep = yta.reports().query(
                    ids="channel==MINE",
                    startDate="2020-01-01",
                    endDate=today_str,
                    metrics="views,estimatedMinutesWatched,averageViewPercentage",
                    dimensions="video",
                    filters="video==" + ",".join(vid_ids[:50]),
                ).execute()
                headers = [c.get("name") for c in rep.get("columnHeaders", [])]
                for r in rep.get("rows", []) or []:
                    row_map = dict(zip(headers, r))
                    vid = row_map.get("video")
                    if vid:
                        analytics_by_id[vid] = row_map
            except Exception:
                pass

    if not stats_by_id and not analytics_by_id:
        return logs

    with DATA_LOCK:
        latest_logs = read_json(PUBLISH_LOG_FILE, [])
        if not isinstance(latest_logs, list):
            return logs
        changed = False
        for row in latest_logs:
            vid = row.get("video_id") or extract_youtube_video_id(row.get("url") or "")
            if not vid:
                continue
            if row.get("video_id") != vid:
                row["video_id"] = vid
                changed = True
            st = stats_by_id.get(vid)
            an = analytics_by_id.get(vid)
            if st:
                if "viewCount" in st:
                    row["views"] = _format_count_display(st["viewCount"])
                    changed = True
                if "likeCount" in st:
                    row["likes"] = _format_count_display(st["likeCount"])
                    changed = True
                if "commentCount" in st:
                    row["comments"] = _format_count_display(st["commentCount"])
                    changed = True
            if an:
                avg_pct = an.get("averageViewPercentage")
                mins = an.get("estimatedMinutesWatched")
                if avg_pct is not None:
                    row["avg_view_pct"] = f"{float(avg_pct):.1f}%"
                    changed = True
                if mins is not None:
                    row["watch_minutes"] = f"{round(float(mins), 1)}m"
                    changed = True
        if changed:
            write_json_atomic(PUBLISH_LOG_FILE, latest_logs)
        return latest_logs


def disconnect_oauth() -> Dict[str, Any]:
    global _EXPLICITLY_DISCONNECTED
    _EXPLICITLY_DISCONNECTED = True
    if TOKEN_FILE.exists():
        try:
            TOKEN_FILE.unlink()
        except OSError:
            pass
    _invalidate_oauth_status_cache()
    return {"status": "success", "connected": False}


def _find_episode_thumbnail(episode_id: str) -> Optional[Path]:
    """Locate an uploaded Story Studio / episode thumbnail image inside episodes/<ep>/media."""
    ep_path = assembly_service._find_episode_dir(episode_id)
    if not ep_path:
        return None
    media_dir = ep_path / "media"
    if not media_dir.exists():
        return None

    cfg_path = ep_path / "story_config.json"
    if cfg_path.exists():
        cfg = read_json(cfg_path, {})
        thumb_name = str(cfg.get("thumbnail_file") or "").strip() if isinstance(cfg, dict) else ""
        if thumb_name:
            cand = media_dir / Path(thumb_name).name
            if cand.is_file() and cand.suffix.lower() in assembly_service.IMAGE_EXTS:
                return cand

    for prefix in (f"{episode_id}_thumb.", f"{episode_id}_cover."):
        for f in sorted(media_dir.iterdir()):
            if f.is_file() and f.name.lower().startswith(prefix.lower()) and f.suffix.lower() in assembly_service.IMAGE_EXTS:
                return f

    for f in sorted(media_dir.iterdir()):
        if not f.is_file() or f.suffix.lower() not in assembly_service.IMAGE_EXTS:
            continue
        low = f.name.lower()
        if "thumb" in low or "cover" in low:
            return f
    return None


def get_episode_thumbnail_meta(episode_id: str) -> Dict[str, Any]:
    """Return lightweight metadata + static URL for an episode's custom thumbnail if present."""
    thumb = _find_episode_thumbnail(episode_id)
    if not thumb:
        return {
            "episode_id": episode_id,
            "has_thumbnail": False,
            "filename": None,
            "thumbnail_url": None,
            "size_kb": 0,
        }
    try:
        rel = str(thumb.relative_to(BASE_DIR)).replace("\\", "/")
    except Exception:
        rel = None
    return {
        "episode_id": episode_id,
        "has_thumbnail": bool(rel),
        "filename": thumb.name,
        "thumbnail_url": f"/{rel}" if rel else None,
        "size_kb": round(thumb.stat().st_size / 1024, 1),
    }


def _prepare_youtube_thumbnail_upload(thumb_path: Path, tmp_dir: Path) -> Tuple[Path, str]:
    """Ensure thumbnail is YouTube-compatible JPEG/PNG under 2 MB."""
    ext = thumb_path.suffix.lower()
    if ext in (".jpg", ".jpeg", ".png") and thumb_path.stat().st_size <= 1_950_000:
        return thumb_path, ("image/png" if ext == ".png" else "image/jpeg")

    try:
        from PIL import Image, ImageOps

        with Image.open(str(thumb_path)) as im:
            im = ImageOps.exif_transpose(im)
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            elif im.mode == "L":
                im = im.convert("RGB")
            im.thumbnail((1920, 1920), Image.Resampling.LANCZOS)
            out_path = tmp_dir / "yt_thumb.jpg"
            for q in (92, 84, 74, 62):
                im.save(str(out_path), format="JPEG", quality=q, optimize=True)
                if out_path.stat().st_size <= 1_950_000:
                    return out_path, "image/jpeg"
            return out_path, "image/jpeg"
    except Exception:
        return thumb_path, ("image/png" if ext == ".png" else "image/jpeg")


def upload_episode_short(
    episode_id: str,
    title: Optional[str] = None,
    description: Optional[str] = None,
    tags: Optional[List[str]] = None,
    privacy_status: str = "public",
    publish_at_utc: Optional[str] = None,
    category_id: str = "22",
) -> Dict[str, Any]:
    """Upload an episode's assembled final_render.mp4 directly to the connected YouTube channel."""
    creds = _load_valid_credentials()
    if not creds:
        raise ValueError("YouTube channel not connected. Open Settings -> Connect YouTube Channel first.")

    ep = episode_service.get_episode_by_id(episode_id)
    if not ep:
        raise ValueError(f"Episode {episode_id} not found.")

    ep_path = assembly_service._find_episode_dir(episode_id)
    rel_out = ep.get("output_file")
    mp4_path = (BASE_DIR / rel_out).resolve() if rel_out else (ep_path / "final_render.mp4" if ep_path else None)
    if not mp4_path or not mp4_path.exists():
        raise ValueError(f"Assembled final_render.mp4 not found for {episode_id}. Assemble Final Cut in Episode Tracker first.")

    clean_title = re.sub(r"[<>]", " ", (title or ep.get("title") or episode_id)).strip()
    clean_title = re.sub(r"\s+", " ", clean_title) or episode_id
    if "#shorts" not in clean_title.lower() and len(clean_title) <= 92:
        clean_title = f"{clean_title} #Shorts"
    clean_title = clean_title[:100]

    default_desc_parts = [
        ep.get("topic") or "",
        ep.get("angle") or "",
        f"Audio vibe: {ep['audio_cue']}" if ep.get("audio_cue") else "",
        "#Shorts",
    ]
    raw_desc = (description if description is not None else "\n\n".join([p for p in default_desc_parts if p])).strip()
    clean_desc = re.sub(r"[<>]", " ", raw_desc)[:5000]

    # YouTube enforces a 500-character aggregate tag limit and rejects '<' or '>'
    ep_tags = ep.get("tags") if isinstance(ep.get("tags"), list) else []
    raw_tag_pool = tags if (tags and len(tags) > 0) else (ep_tags or ["Shorts", "Viral", "Trending", "Storytelling"])
    clean_tags: List[str] = []
    tags_char_budget = 0
    for raw_tag in raw_tag_pool:
        t = re.sub(r"[<>]", "", str(raw_tag or "")).strip().lstrip("#")
        if not t or t.lower() in {x.lower() for x in clean_tags}:
            continue
        cost = len(t) + (2 if " " in t else 0) + (1 if clean_tags else 0)
        if tags_char_budget + cost > 480:
            break
        clean_tags.append(t)
        tags_char_budget += cost

    # Append 3-5 searchable #hashtags in description if not already present
    existing_hashtags = len(re.findall(r"#\w+", clean_desc))
    if existing_hashtags < 2 and clean_tags:
        extra_hash = " ".join(
            f"#{re.sub(r'[^a-zA-Z0-9_]', '', t)}"
            for t in clean_tags[:5]
            if re.sub(r"[^a-zA-Z0-9_]", "", t)
        )
        if extra_hash and len(clean_desc) + len(extra_hash) + 2 <= 5000:
            clean_desc = (clean_desc + "\n\n" + extra_hash).strip()

    priv = (privacy_status or "public").lower().strip()
    status_block: Dict[str, Any] = {"selfDeclaredMadeForKids": False}

    if priv == "scheduled":
        if not publish_at_utc:
            raise ValueError("Select a future Publish Date & Time for scheduled YouTube upload.")
        try:
            iso_norm = str(publish_at_utc).strip().replace("Z", "+00:00")
            sched_dt = datetime.fromisoformat(iso_norm)
            if sched_dt.tzinfo is None:
                sched_dt = sched_dt.replace(tzinfo=timezone.utc)
            if sched_dt <= datetime.now(timezone.utc):
                raise ValueError("Scheduled YouTube publish time must be in the future.")
        except ValueError as ve:
            raise ValueError(f"Invalid scheduled publish time: {ve}")
        # YouTube requires privacyStatus='private' alongside RFC3339 publishAt timestamp
        status_block["privacyStatus"] = "private"
        status_block["publishAt"] = publish_at_utc
    elif priv in ("private", "unlisted", "public"):
        status_block["privacyStatus"] = priv
    else:
        raise ValueError(f"Unsupported privacy status: {privacy_status}")

    body = {
        "snippet": {
            "title": clean_title,
            "description": clean_desc,
            "tags": clean_tags[:25],
            "categoryId": category_id or "22",
        },
        "status": status_block,
    }

    from googleapiclient.discovery import build
    from googleapiclient.errors import HttpError
    from googleapiclient.http import MediaFileUpload

    yt = build("youtube", "v3", credentials=creds, cache_discovery=False)
    media = MediaFileUpload(str(mp4_path), mimetype="video/mp4", chunksize=4 * 1024 * 1024, resumable=True)
    request_upload = yt.videos().insert(part="snippet,status", body=body, media_body=media)

    response = None
    try:
        while response is None:
            _, response = request_upload.next_chunk()
    except HttpError as he:
        err_msg = str(he)
        try:
            err_data = json.loads(he.content.decode("utf-8"))
            err_msg = err_data.get("error", {}).get("message") or err_msg
        except Exception:
            pass
        raise ValueError(f"YouTube API rejected upload: {err_msg}")

    video_id = response.get("id")
    shorts_url = f"https://www.youtube.com/shorts/{video_id}" if video_id else ""

    # Automatically upload Story Studio / episode custom thumbnail before storage purge
    thumb_path = _find_episode_thumbnail(episode_id)
    thumbnail_uploaded = False
    thumbnail_file_name = thumb_path.name if thumb_path else None
    thumbnail_warning: Optional[str] = None
    if thumb_path and video_id:
        try:
            with tempfile.TemporaryDirectory(prefix="yt_thumb_") as tdir:
                up_thumb, thumb_mime = _prepare_youtube_thumbnail_upload(thumb_path, Path(tdir))
                thumb_media = MediaFileUpload(str(up_thumb), mimetype=thumb_mime, resumable=False)
                yt.thumbnails().set(videoId=video_id, media_body=thumb_media).execute()
                thumbnail_uploaded = True
        except HttpError as the:
            t_msg = str(the)
            try:
                t_err = json.loads(the.content.decode("utf-8"))
                t_msg = t_err.get("error", {}).get("message") or t_msg
            except Exception:
                pass
            thumbnail_warning = f"Custom thumbnail skipped by YouTube: {t_msg}"
        except Exception as tex:
            thumbnail_warning = f"Custom thumbnail upload skipped: {tex}"

    next_ep_status = "scheduled" if priv == "scheduled" else ("published" if priv in ("public", "unlisted") else ep.get("status", "ready"))
    next_ep_stage = "Scheduled for Release" if priv == "scheduled" else ("Published" if priv in ("public", "unlisted") else "Uploaded to YouTube (Private)")
    ep_updates: Dict[str, Any] = {
        "youtube_video_id": video_id,
        "youtube_url": shorts_url,
        "status": next_ep_status,
        "stage": next_ep_stage,
    }
    if publish_at_utc:
        ep_updates["scheduled_date"] = publish_at_utc[:16].replace("T", " ")

    # Fetch immediate video statistics if available
    init_views = "0"
    try:
        st_resp = yt.videos().list(part="statistics", id=video_id).execute() if video_id else {}
        st_items = st_resp.get("items", [])
        if st_items and "viewCount" in (st_items[0].get("statistics") or {}):
            init_views = _format_count_display(st_items[0]["statistics"]["viewCount"])
    except Exception:
        pass

    # Record lightweight entry in Publish Log under shared lock
    with DATA_LOCK:
        logs = read_json(PUBLISH_LOG_FILE, [])
        if not isinstance(logs, list):
            logs = []

        log_date = publish_at_utc[:10] if publish_at_utc else datetime.now().strftime("%Y-%m-%d")
        log_entry = {
            "episode_id": episode_id,
            "video_id": video_id,
            "title": clean_title,
            "platform": f"YouTube Shorts ({priv.title()})",
            "date": log_date,
            "url": shorts_url,
            "views": init_views,
            "avg_view_pct": "—",
        }
        logs = [r for r in logs if r.get("episode_id") != episode_id]
        logs.insert(0, log_entry)
        write_json_atomic(PUBLISH_LOG_FILE, logs)

    # Save YouTube ID/URL & status before storage cleanup (1-part keeps script; multi-part keeps video too)
    episode_service.update_episode(episode_id, ep_updates)
    purged_storage = False
    if priv in ("public", "unlisted"):
        purged_storage = episode_service.purge_published_episode_storage(episode_id)

    if purged_storage:
        msg = f"Published {episode_id} to YouTube ({priv}) & cleaned video files (script saved)!"
    else:
        msg = f"Published {episode_id} to YouTube ({priv})!"
    if thumbnail_uploaded:
        msg += " Custom thumbnail applied!"
    elif thumbnail_warning:
        msg += f" ({thumbnail_warning})"
    return {
        "status": "success",
        "video_id": video_id,
        "url": shorts_url,
        "privacy_status": priv,
        "publish_at": publish_at_utc,
        "purged_storage": purged_storage,
        "thumbnail_uploaded": thumbnail_uploaded,
        "thumbnail_file": thumbnail_file_name,
        "thumbnail_warning": thumbnail_warning,
        "message": msg,
    }


def parse_scheduled_due_utc(ep: Dict[str, Any]) -> Optional[datetime]:
    """Parse an episode's scheduled release slot into an aware UTC datetime."""
    raw_utc = str(ep.get("scheduled_at_utc") or "").strip()
    if raw_utc:
        try:
            dt = datetime.fromisoformat(raw_utc.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc)
        except Exception:
            pass

    raw_local = str(ep.get("scheduled_date") or "").strip()
    if raw_local and raw_local not in ("Unscheduled", "TBD"):
        for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d"):
            try:
                naive = datetime.strptime(raw_local[:16] if fmt.endswith("%M") else raw_local[:10], fmt)
                return naive.astimezone().astimezone(timezone.utc)
            except Exception:
                continue
    return None


def _is_episode_due_for_auto_upload(ep: Dict[str, Any], now_utc: datetime) -> bool:
    if ep.get("status") != "scheduled":
        return False
    if ep.get("youtube_video_id"):
        return False
    if ep.get("auto_upload", True) is False:
        return False
    due_dt = parse_scheduled_due_utc(ep)
    return due_dt is not None and now_utc >= due_dt


def process_due_scheduled_uploads(force: bool = False) -> Dict[str, Any]:
    """Cron job: automatically upload any due scheduled episodes whose release time has arrived."""
    with _CRON_LOCK:
        now_utc = datetime.now(timezone.utc)
        now_ts = now_utc.timestamp()
        episodes = episode_service.get_all_episodes()
        due_eps = [ep for ep in episodes if _is_episode_due_for_auto_upload(ep, now_utc)]

        uploaded: List[Dict[str, Any]] = []
        errors: List[Dict[str, Any]] = []
        skipped_cooldown = 0

        if due_eps:
            creds = _load_valid_credentials()
            for ep in due_eps:
                ep_id = ep.get("id", "")
                if not ep_id:
                    continue

                last_try = float(ep.get("auto_upload_last_attempt_ts") or 0.0)
                if not force and last_try and (now_ts - last_try) < _CRON_RETRY_COOLDOWN_SEC:
                    skipped_cooldown += 1
                    continue

                ep_path = assembly_service._find_episode_dir(ep_id)
                rel_out = ep.get("output_file")
                mp4_path = (BASE_DIR / rel_out).resolve() if rel_out else (ep_path / "final_render.mp4" if ep_path else None)
                if not mp4_path or not mp4_path.exists():
                    err_msg = "Final MP4 not rendered yet — build or upload video before scheduled time."
                    episode_service.update_episode(ep_id, {
                        "auto_upload_error": err_msg,
                        "auto_upload_last_attempt_ts": now_ts,
                    })
                    errors.append({"episode_id": ep_id, "error": err_msg})
                    continue

                if not creds:
                    err_msg = "YouTube channel not connected in Settings — connect OAuth for auto-upload."
                    episode_service.update_episode(ep_id, {
                        "auto_upload_error": err_msg,
                        "auto_upload_last_attempt_ts": now_ts,
                    })
                    errors.append({"episode_id": ep_id, "error": err_msg})
                    continue

                priv = str(ep.get("auto_upload_privacy") or "public").lower().strip()
                if priv not in ("public", "unlisted", "private"):
                    priv = "public"

                try:
                    up_res = upload_episode_short(ep_id, privacy_status=priv)
                    uploaded.append({
                        "episode_id": ep_id,
                        "title": ep.get("title", ep_id),
                        "video_id": up_res.get("video_id"),
                        "url": up_res.get("url"),
                        "privacy_status": priv,
                    })
                    if email_service.get_email_notification_status().get("configured"):
                        try:
                            email_service.send_notification(
                                subject=f"YT Shorts Auto-Uploaded: {ep.get('title', ep_id)} ({priv.title()})",
                                message=(
                                    f"Scheduled Short uploaded automatically by YT Shorts Cron:\n\n"
                                    f"Episode: {ep_id} — {ep.get('title', '')}\n"
                                    f"Visibility: {priv}\n"
                                    f"Scheduled Slot: {ep.get('scheduled_date', '')}\n"
                                    f"YouTube URL: {up_res.get('url', '')}\n"
                                ),
                            )
                        except Exception:
                            pass
                except Exception as exc:
                    err_msg = str(exc)[:220]
                    episode_service.update_episode(ep_id, {
                        "auto_upload_error": err_msg,
                        "auto_upload_last_attempt_ts": now_ts,
                    })
                    errors.append({"episode_id": ep_id, "error": err_msg})

        run_stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        if uploaded:
            summary = f"Uploaded {len(uploaded)} scheduled Short(s)"
        elif errors:
            summary = f"{len(errors)} due upload(s) need attention"
        elif due_eps and skipped_cooldown:
            summary = f"{skipped_cooldown} due upload(s) waiting retry cooldown"
        else:
            summary = "No due scheduled Shorts right now"

        _CRON_STATE["last_run_at"] = run_stamp
        _CRON_STATE["last_summary"] = summary
        if uploaded:
            _CRON_STATE["last_uploaded"] = (uploaded + list(_CRON_STATE.get("last_uploaded") or []))[:10]
        _CRON_STATE["last_errors"] = errors[:10]

        return {
            "status": "success",
            "checked_at": run_stamp,
            "due_count": len(due_eps),
            "uploaded_count": len(uploaded),
            "uploaded": uploaded,
            "errors": errors,
            "skipped_cooldown": skipped_cooldown,
            "summary": summary,
        }


def get_cron_status() -> Dict[str, Any]:
    now_utc = datetime.now(timezone.utc)
    episodes = episode_service.get_all_episodes()
    scheduled_auto = [
        e for e in episodes
        if e.get("status") == "scheduled"
        and not e.get("youtube_video_id")
        and e.get("auto_upload", True) is not False
    ]
    due_pending = [e for e in scheduled_auto if _is_episode_due_for_auto_upload(e, now_utc)]
    email_service._load_env_vars()
    return {
        "enabled": True,
        "interval_sec": 60,
        "scheduled_auto_count": len(scheduled_auto),
        "due_pending_count": len(due_pending),
        "webhook_secret_configured": bool(os.environ.get("CRON_SECRET", "").strip()),
        "last_run_at": _CRON_STATE.get("last_run_at"),
        "last_summary": _CRON_STATE.get("last_summary"),
        "last_uploaded": _CRON_STATE.get("last_uploaded", []),
        "last_errors": _CRON_STATE.get("last_errors", []),
    }
