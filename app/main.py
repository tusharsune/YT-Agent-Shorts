import asyncio
import hmac
import html
import json
import logging
import os
import re
from contextlib import asynccontextmanager
from datetime import datetime, time as dt_time, timedelta, timezone
from pathlib import Path
from typing import Optional, List, Dict, Any, Tuple
from fastapi import FastAPI, HTTPException, UploadFile, File, Form, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, Response

from app.services import (
    episode_service,
    prompt_service,
    prompt_extractor,
    script_service,
    assembly_service,
    settings_service,
    auth_service,
    email_service,
    story_studio_service,
    trend_service,
    youtube_service,
)

if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("yt_shorts.api")

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = Path(__file__).resolve().parent / "static"
DATA_DIR = BASE_DIR / "data"

MAX_MEDIA_UPLOAD_BYTES = 150 * 1024 * 1024
MAX_ZIP_UPLOAD_BYTES = 300 * 1024 * 1024
MAX_JSON_UPLOAD_BYTES = 1 * 1024 * 1024
ALLOWED_FULFILL_EXTS = {
    ".png", ".jpg", ".jpeg", ".webp",
    ".mp4", ".mov", ".webm", ".mkv",
    ".mp3", ".wav", ".m4a", ".aac", ".ogg",
}


async def _read_upload_limited(file: UploadFile, max_bytes: int, label: str = "file") -> bytes:
    """Read an UploadFile in chunks with a hard upper size limit to prevent RAM exhaustion."""
    chunks = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Uploaded {label} exceeds max allowed size ({max_bytes // (1024 * 1024)} MB).",
            )
        chunks.append(chunk)
    return b"".join(chunks)


@asynccontextmanager
async def lifespan(app: FastAPI):
    stop_event = asyncio.Event()

    async def _trend_scheduler_loop():
        while not stop_event.is_set():
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=900)
            except asyncio.TimeoutError:
                try:
                    cfg = trend_service.get_watchlist_config()
                    hours = int(cfg.get("auto_scan_hours") or 0)
                    if hours > 0:
                        store = trend_service.get_trends_store()
                        last_at = store.get("last_scan_at")
                        due = True
                        if last_at:
                            try:
                                prev_dt = datetime.strptime(last_at, "%Y-%m-%d %H:%M:%S")
                                due = (datetime.now() - prev_dt).total_seconds() >= hours * 3600
                            except Exception:
                                due = True
                        if due:
                            await asyncio.to_thread(trend_service.run_trend_scan, True)
                except Exception as exc:
                    logger.warning("Background trend scheduler iteration failed: %s", exc)

    async def _scheduled_upload_cron_loop():
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=8)
        except asyncio.TimeoutError:
            pass
        while not stop_event.is_set():
            try:
                await asyncio.to_thread(youtube_service.process_due_scheduled_uploads, False)
            except Exception as exc:
                logger.warning("Scheduled upload cron iteration failed: %s", exc)
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=60)
            except asyncio.TimeoutError:
                continue

    trend_task = asyncio.create_task(_trend_scheduler_loop())
    cron_task = asyncio.create_task(_scheduled_upload_cron_loop())
    try:
        yield
    finally:
        stop_event.set()
        trend_task.cancel()
        cron_task.cancel()


app = FastAPI(title="YT Shorts — Viral Shorts Studio API", version="2.0.0", lifespan=lifespan)


STUDIO_AUTH_REQUIRED = os.environ.get("STUDIO_AUTH_REQUIRED", "true").strip().lower() not in ("0", "false", "no", "off")
_AUTH_EXEMPT_API_PATHS = {
    "/api/health",
    "/api/auth/login",
    "/api/auth/otp/request",
    "/api/auth/otp/verify",
    "/api/auth/forgot-password",
    "/api/auth/reset-password/verify",
    "/api/auth/reset-password",
    "/api/auth/logout",
    "/api/auth/hint",
    "/api/youtube/auth/callback",
}


def _extract_session_token(request: Request) -> Optional[str]:
    auth_hdr = (request.headers.get("authorization") or "").strip()
    if auth_hdr.lower().startswith("bearer "):
        return auth_hdr[7:].strip()
    cookie_tok = (request.cookies.get("yt_studio_session") or "").strip()
    return cookie_tok or None


@app.exception_handler(Exception)
async def global_json_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled error on %s %s: %s", request.method, request.url.path, exc)
    return JSONResponse(status_code=500, content={"detail": f"Internal server error: {str(exc)}"})


def _has_valid_cron_secret(request: Request) -> bool:
    expected = os.environ.get("CRON_SECRET", "").strip()
    if not expected:
        return False
    provided = (
        request.headers.get("x-cron-key")
        or request.query_params.get("key")
        or ""
    ).strip()
    if not provided:
        return False
    return hmac.compare_digest(provided, expected)


@app.middleware("http")
async def enforce_studio_auth(request: Request, call_next):
    path = request.url.path
    if (
        STUDIO_AUTH_REQUIRED
        and request.method != "OPTIONS"
        and (path.startswith("/api/") or path.startswith("/episodes-media/"))
        and path not in _AUTH_EXEMPT_API_PATHS
    ):
        if path == "/api/cron/run-scheduled" and _has_valid_cron_secret(request):
            return await call_next(request)
        token = _extract_session_token(request)
        if not auth_service.verify_session_token(token):
            return JSONResponse(
                status_code=401,
                content={"detail": "Studio session locked or expired. Please unlock to continue."},
            )
    response = await call_next(request)
    if path.startswith("/static/css/") or path.startswith("/static/js/"):
        response.headers["Cache-Control"] = "public, max-age=0, must-revalidate"
    return response

_allowed_origins_env = [o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins_env or ["*"],
    allow_credentials=bool(_allowed_origins_env),
    allow_methods=["*"],
    allow_headers=["*"],
)

# ----------------- Static Mounts -----------------
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

if (BASE_DIR / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(BASE_DIR / "assets")), name="assets")

(BASE_DIR / "episodes").mkdir(parents=True, exist_ok=True)
app.mount("/episodes-media", StaticFiles(directory=str(BASE_DIR / "episodes")), name="episodes-media")

_fonts_dir = (STATIC_DIR / "fonts") if (STATIC_DIR / "fonts").exists() else (BASE_DIR / "pegboard-react" / "public" / "fonts")
if _fonts_dir.exists():
    app.mount("/fonts", StaticFiles(directory=str(_fonts_dir)), name="fonts")

def _static_asset_ver(rel_path: str) -> str:
    try:
        return str(int((STATIC_DIR / rel_path).stat().st_mtime))
    except Exception:
        return "1"


@app.get("/")
def serve_index():
    index_file = STATIC_DIR / "index.html"
    if index_file.exists():
        raw_html = index_file.read_text(encoding="utf-8")
        css_ver = _static_asset_ver("css/app.css")
        js_ver = _static_asset_ver("js/app.js")
        story_js_ver = _static_asset_ver("js/story_studio.js")
        raw_html = re.sub(
            r'href="/static/css/app\.css(?:\?[^"]*)?"',
            f'href="/static/css/app.css?v={css_ver}"',
            raw_html,
        )
        raw_html = re.sub(
            r'src="/static/js/app\.js(?:\?[^"]*)?"',
            f'src="/static/js/app.js?v={js_ver}"',
            raw_html,
        )
        raw_html = re.sub(
            r'src="/static/js/story_studio\.js(?:\?[^"]*)?"',
            f'src="/static/js/story_studio.js?v={story_js_ver}"',
            raw_html,
        )
        return HTMLResponse(
            content=raw_html,
            headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
        )
    return {"message": "YT Shorts API Running. index.html not found in static directory."}


@app.get("/api/health")
def health_check():
    return {"status": "ok", "version": "2.0.0"}

# ----------------- Authentication API (Email OTP & Creator Vault) -----------------
def _set_auth_cookie(request: Request, response: Response, token: Optional[str]) -> None:
    if not token:
        return
    fwd_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    is_https = request.url.scheme == "https" or fwd_proto == "https"
    response.set_cookie(
        key="yt_studio_session",
        value=token,
        httponly=True,
        samesite="lax",
        secure=is_https,
        path="/",
        max_age=7 * 86400,
    )


def _resolve_public_base_url(request: Request) -> str:
    app_base = os.environ.get("APP_BASE_URL", "").strip().rstrip("/")
    if app_base:
        return app_base
    origin = str(request.base_url).rstrip("/")
    fwd_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if fwd_proto == "https" and origin.startswith("http://"):
        origin = "https://" + origin[len("http://"):]
    return origin


@app.post("/api/auth/login")
def login_endpoint(payload: Dict[str, Any], request: Request, response: Response):
    username = str(payload.get("username") or "").strip()
    password = str(payload.get("password") or "").strip()
    res = auth_service.verify_credentials(username, password)
    if "error" in res:
        raise HTTPException(status_code=401, detail=res["error"])
    _set_auth_cookie(request, response, res.get("token"))
    return res


@app.post("/api/auth/otp/request")
async def request_otp_endpoint(payload: Dict[str, Any]):
    email_input = str(payload.get("email") or "").strip()
    res = await asyncio.to_thread(auth_service.request_login_otp, email_input)
    if "error" in res:
        status_code = 429 if "wait " in res["error"].lower() else 400
        raise HTTPException(status_code=status_code, detail=res["error"])
    return res


@app.post("/api/auth/otp/verify")
def verify_otp_endpoint(payload: Dict[str, Any], request: Request, response: Response):
    email_input = str(payload.get("email") or "").strip()
    otp_code = str(payload.get("otp") or "").strip()
    res = auth_service.verify_login_otp(email_input, otp_code)
    if "error" in res:
        raise HTTPException(status_code=401, detail=res["error"])
    _set_auth_cookie(request, response, res.get("token"))
    return res


@app.post("/api/auth/forgot-password")
async def forgot_password_endpoint(request: Request):
    base_url = _resolve_public_base_url(request)
    res = await asyncio.to_thread(auth_service.request_password_reset_link, base_url)
    if "error" in res:
        raise HTTPException(status_code=400, detail=res["error"])
    return res


@app.get("/api/auth/reset-password/verify")
def verify_reset_token_endpoint(token: str = Query("")):
    valid = bool(auth_service.verify_reset_token(token))
    return {"valid": valid}


@app.post("/api/auth/reset-password")
def complete_reset_password_endpoint(payload: Dict[str, Any]):
    token = str(payload.get("token") or "").strip()
    new_password = str(payload.get("new_password") or "").strip()
    res = auth_service.complete_password_reset(token, new_password)
    if "error" in res:
        raise HTTPException(status_code=400, detail=res["error"])
    return res

@app.post("/api/auth/logout")
def logout_endpoint(response: Response):
    response.delete_cookie(key="yt_studio_session", path="/")
    return {"status": "success"}

@app.get("/api/auth/hint")
def password_hint_endpoint():
    return auth_service.get_password_hint()

# ----------------- Overview API -----------------
@app.get("/api/overview")
def get_overview():
    episodes = episode_service.get_all_episodes()
    prompts = prompt_service.get_prompts()

    pending_list = [p for p in prompts if p.get("status") == "pending"]
    pending_prompts = len(pending_list)
    video_count = sum(1 for p in pending_list if p.get("type") == "video")
    audio_count = sum(1 for p in pending_list if p.get("type") == "voice")
    image_count = sum(1 for p in pending_list if p.get("type") == "image")

    if pending_prompts == 0:
        breakdown_text = "All queued prompts fulfilled"
    else:
        parts = []
        if image_count:
            parts.append(f"{image_count} image")
        if video_count:
            parts.append(f"{video_count} video")
        if audio_count:
            parts.append(f"{audio_count} voice")
        breakdown_text = " · ".join(parts) + " waiting"

    active_episodes = [e for e in episodes if e.get("status") != "published"]
    pending_ep_count = sum(
        1 for e in active_episodes
        if ((e.get("total_prompts") or 0) == 0 or (e.get("fulfilled_prompts") or 0) < (e.get("total_prompts") or 0))
    )
    assembled_ep_count = sum(1 for e in active_episodes if e.get("output_file"))
    ready_to_assemble = [
        e for e in active_episodes
        if (e.get("fulfilled_prompts") or 0) > 0 and not e.get("output_file")
    ]
    needs_schedule = [
        e for e in active_episodes
        if e.get("output_file") and (not e.get("scheduled_date") or e.get("scheduled_date") in ("Unscheduled", "TBD"))
    ]

    active_parts = []
    if pending_ep_count:
        active_parts.append(f"{pending_ep_count} awaiting media")
    if len(ready_to_assemble):
        active_parts.append(f"{len(ready_to_assemble)} ready to assemble")
    if assembled_ep_count:
        active_parts.append(f"{assembled_ep_count} MP4 rendered")
    active_breakdown = " · ".join(active_parts) if active_parts else f"{len(episodes)} total in studio"

    scheduled = [
        e for e in active_episodes
        if e.get("scheduled_date") and e.get("scheduled_date") not in ("Unscheduled", "TBD")
    ]
    scheduled.sort(key=lambda e: str(e.get("scheduled_date", "")))
    next_scheduled = scheduled[0] if scheduled else None

    if pending_prompts > 0:
        next_step = {
            "label": f"Fulfill {pending_prompts} pending prompt(s)",
            "detail": breakdown_text,
            "cta": "Open Prompt Queue →",
            "route": "prompt-queue",
        }
    elif ready_to_assemble:
        target = ready_to_assemble[0]
        next_step = {
            "label": f"Ready to assemble {target['id']} — {target.get('title', '')}",
            "detail": f"{target.get('fulfilled_prompts', 0)} of {target.get('total_prompts', 0)} assets uploaded",
            "cta": "Open Episode Tracker →",
            "route": "episode-tracker",
            "episode_id": target["id"],
        }
    elif needs_schedule:
        target = needs_schedule[0]
        next_step = {
            "label": f"Schedule {target['id']} — {target.get('title', '')}",
            "detail": "Final MP4 rendered and ready for a release slot",
            "cta": "Open Calendar →",
            "route": "calendar",
            "episode_id": target["id"],
        }
    elif active_episodes:
        target = active_episodes[0]
        next_step = {
            "label": f"{target['id']} — {target.get('title', '')} is ready",
            "detail": f"Scheduled: {target.get('scheduled_date', 'TBD')} · Preview final MP4 or mark published",
            "cta": "Preview & Publish →",
            "route": "episode-tracker",
            "episode_id": target["id"],
        }
    else:
        next_step = {
            "label": "No active episodes in progress",
            "detail": "Create a new Short concept to generate script and scene prompts",
            "cta": "+ New Short",
            "route": "create-episode",
        }

    pub_file = DATA_DIR / "publish_log.json"
    recent_published = []
    if pub_file.exists():
        try:
            with open(pub_file, "r", encoding="utf-8") as pf:
                raw_pub = json.load(pf)
                if isinstance(raw_pub, list):
                    recent_published = raw_pub[:5]
        except Exception:
            recent_published = []

    trends_store = trend_service.get_trends_store()
    unadapted_trends = [
        t for t in trends_store.get("items", [])
        if not t.get("adapted_episode_id") and not t.get("direct_episode_id")
    ]

    return {
        "pending_prompts_count": pending_prompts,
        "pending_breakdown": breakdown_text,
        "in_progress_count": len(active_episodes),
        "active_breakdown": active_breakdown,
        "total_episodes_count": len(episodes),
        "trends_count": len(unadapted_trends),
        "top_trend": unadapted_trends[0] if unadapted_trends else None,
        "next_scheduled": next_scheduled,
        "next_step": next_step,
        "active_workbench": active_episodes[:5],
        "recent_published": recent_published,
    }

# ----------------- Episodes API -----------------
@app.get("/api/episodes")
def list_episodes(filter: Optional[str] = Query("all")):
    return episode_service.get_all_episodes(filter_stage=filter)

@app.post("/api/episodes")
def create_new_episode(payload: Dict[str, Any]):
    title = str(payload.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Episode title is required.")
    return episode_service.create_episode(payload)

@app.get("/api/episodes/{episode_id}")
def get_single_episode(episode_id: str):
    ep = episode_service.get_episode_by_id(episode_id)
    if not ep:
        raise HTTPException(status_code=404, detail="Episode not found")
    return ep

@app.put("/api/episodes/{episode_id}")
def update_episode_endpoint(episode_id: str, payload: Dict[str, Any]):
    updated = episode_service.update_episode(episode_id, payload)
    if not updated:
        raise HTTPException(status_code=404, detail="Episode not found")
    return updated

@app.delete("/api/episodes/{episode_id}")
def delete_episode_endpoint(episode_id: str):
    deleted = episode_service.delete_episode(episode_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Episode not found")
    return {"status": "success", "deleted_id": episode_id}

@app.get("/api/episodes/{episode_id}/storyboard")
def get_episode_storyboard_endpoint(episode_id: str):
    return assembly_service.get_episode_storyboard(episode_id)

@app.post("/api/episodes/{episode_id}/assemble")
def assemble_episode_endpoint(episode_id: str):
    return assembly_service.start_assemble_episode_background(episode_id)


@app.get("/api/episodes/{episode_id}/assemble/status")
def assemble_episode_status_endpoint(episode_id: str):
    return assembly_service.get_assemble_status(episode_id)

@app.post("/api/episodes/sync")
def sync_pipeline():
    return episode_service.sync_all_pipeline_states()

# ----------------- Prompts Queue API -----------------
@app.get("/api/prompts")
def list_prompts(
    status: Optional[str] = Query("all"),
    type: Optional[str] = Query("all"),
    search: Optional[str] = Query(""),
    episode_id: Optional[str] = Query("all")
):
    return prompt_service.get_prompts(
        status_filter=status,
        type_filter=type,
        search=search,
        episode_id=episode_id,
    )

@app.post("/api/prompts/{prompt_id}/fulfill")
async def fulfill_prompt_endpoint(
    prompt_id: str,
    file: UploadFile = File(...)
):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_FULFILL_EXTS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported media format. Upload PNG/JPG/WEBP, MP4/MOV/WEBM, or MP3/WAV/M4A/AAC/OGG.",
        )
    contents = await _read_upload_limited(file, MAX_MEDIA_UPLOAD_BYTES, label="media file")
    updated = prompt_service.fulfill_prompt_with_file(
        prompt_id=prompt_id,
        filename=file.filename or "asset",
        file_bytes=contents
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Prompt not found")
    return {"status": "success", "prompt": updated}

@app.post("/api/prompts/{prompt_id}/mark-fulfilled")
def mark_prompt_fulfilled(prompt_id: str, payload: Optional[Dict[str, Any]] = None):
    updated = prompt_service.mark_prompt_fulfilled(prompt_id)
    if not updated:
        raise HTTPException(status_code=404, detail="Prompt not found")
    return {"status": "success", "prompt": updated}

@app.get("/api/prompts/export")
def export_all_prompts_endpoint(status: Optional[str] = Query("all")):
    text = prompt_extractor.generate_batch_export_text("all", status_filter=status or "all")
    return PlainTextResponse(content=text, media_type="text/plain; charset=utf-8")

@app.get("/api/prompts/export-bundle")
def export_prompts_bundle_endpoint(
    episode_id: Optional[str] = Query("all"),
    status: Optional[str] = Query("pending")
):
    return prompt_extractor.generate_batch_export_bundle(
        episode_id=episode_id or "all",
        status_filter=status or "pending"
    )

@app.post("/api/prompts/bulk-upload-zip")
async def bulk_upload_zip_endpoint(
    file: UploadFile = File(...),
    episode_id: Optional[str] = Form(None)
):
    fname = (file.filename or "").lower()
    if not fname.endswith(".zip"):
        raise HTTPException(status_code=400, detail="Uploaded file must be a .zip archive")
    contents = await _read_upload_limited(file, MAX_ZIP_UPLOAD_BYTES, label="ZIP archive")
    try:
        res = prompt_extractor.bulk_fulfill_from_zip(contents, target_episode_id=episode_id)
        return res
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/prompts/bulk-upload-files")
async def bulk_upload_files_endpoint(
    files: List[UploadFile] = File(...),
    episode_id: Optional[str] = Form(None),
):
    if not files:
        raise HTTPException(status_code=400, detail="Select at least one media file or .zip archive.")

    payload_items: List[Tuple[str, bytes]] = []
    batch_bytes = 0
    for up in files:
        fname = up.filename or "upload.bin"
        ext = Path(fname).suffix.lower()
        if ext != ".zip" and ext not in ALLOWED_FULFILL_EXTS:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported file type '{fname}'. Upload PNG/JPG/WEBP, MP4/MOV/WEBM, MP3/WAV/M4A/AAC/OGG, or .zip.",
            )
        per_cap = MAX_ZIP_UPLOAD_BYTES if ext == ".zip" else MAX_MEDIA_UPLOAD_BYTES
        data = await _read_upload_limited(up, per_cap, label=fname)
        batch_bytes += len(data)
        if batch_bytes > MAX_ZIP_UPLOAD_BYTES:
            raise HTTPException(
                status_code=413,
                detail=f"Combined upload batch exceeds max allowed size ({MAX_ZIP_UPLOAD_BYTES // (1024 * 1024)} MB).",
            )
        payload_items.append((fname, data))

    try:
        return prompt_extractor.bulk_fulfill_from_files(payload_items, target_episode_id=episode_id)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

# ----------------- Scripts API -----------------
@app.get("/api/scripts")
def list_scripts():
    episodes = episode_service.get_all_episodes()
    series_list = story_studio_service._get_series_list()
    series_map = {s.get("id"): s for s in series_list if s.get("id")}
    scripts = []
    for ep in episodes:
        s = script_service.get_script_by_episode_id(ep["id"])
        ser_id = ep.get("story_series_id")
        ser = series_map.get(ser_id) if ser_id else None
        s["ep_status"] = ep.get("status") or "draft"
        s["stage"] = ep.get("stage") or s.get("status") or "Draft"
        s["has_video"] = bool(ep.get("output_file"))
        s["story_series_id"] = ser_id
        s["story_topic"] = ser.get("topic") if ser else None
        s["part_number"] = ep.get("story_part_number")
        s["part_count"] = (len(ser.get("parts") or []) or int(ser.get("part_count") or 1)) if ser else 1
        s["category"] = (
            str(ep.get("category") or "").strip()
            or (str(ser.get("category") or "").strip() if ser else "")
            or story_studio_service.infer_story_category(ep.get("topic") or ep.get("title") or "", ep.get("angle") or "")
        )
        scripts.append(s)
    return scripts

@app.get("/api/scripts/{episode_id}")
def get_script(episode_id: str):
    return script_service.get_script_by_episode_id(episode_id)

@app.put("/api/scripts/{episode_id}")
def update_script(episode_id: str, payload: Dict[str, Any]):
    content = str(payload.get("content") or "")
    saved = script_service.save_script_content(episode_id, content)
    return {"status": "success" if saved else "failed"}


@app.post("/api/scripts/{episode_id}/ai-generate")
async def ai_generate_script_endpoint(episode_id: str, payload: Optional[Dict[str, Any]] = None):
    body = payload or {}
    return await asyncio.to_thread(
        script_service.generate_script_with_gemini,
        episode_id,
        body.get("current_markdown", ""),
        body.get("instruction", ""),
        body.get("target_duration"),
    )


@app.post("/api/episodes/{episode_id}/ai-refine")
async def ai_refine_episode_endpoint(episode_id: str, payload: Dict[str, Any]):
    try:
        return await asyncio.to_thread(
            script_service.ai_refine_episode_with_gemini,
            episode_id,
            payload.get("message", ""),
            payload.get("current_markdown", ""),
            payload.get("target_duration"),
            payload.get("history"),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.post("/api/episodes/{episode_id}/extract-prompts")
def extract_prompts_endpoint(episode_id: str):
    try:
        res = prompt_extractor.extract_and_save_prompts(episode_id)
        return res
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.get("/api/episodes/{episode_id}/prompts/export")
def export_episode_prompts_endpoint(episode_id: str, status: Optional[str] = Query("all")):
    text = prompt_extractor.generate_batch_export_text(episode_id, status_filter=status or "all")
    return PlainTextResponse(content=text, media_type="text/plain; charset=utf-8")

@app.post("/api/scripts/hookscore")
def score_hook(payload: Dict[str, Any]):
    hook = str(payload.get("hook") or "")
    episode_id = payload.get("episode_id")
    return script_service.run_hookscore(hook, episode_id=episode_id)

@app.post("/api/skills/ideate")
def ideate_endpoint(payload: Optional[Dict[str, Any]] = None):
    mode = str((payload or {}).get("mode") or "A")
    seed = str((payload or {}).get("seed") or "")
    return script_service.generate_ideate(mode=mode, seed=seed)

@app.post("/api/skills/voice-direction")
def voice_direction_endpoint(payload: Dict[str, Any]):
    script_text = str(payload.get("script") or "")
    return script_service.generate_voice_direction_cues(script_text)

@app.post("/api/skills/package-lint")
def package_lint_endpoint(payload: Dict[str, Any]):
    title = str(payload.get("title") or "")
    thumb = str(payload.get("thumbnail") or "")
    return script_service.run_title_linter(title, thumb)

# ----------------- Calendar API -----------------
def _parse_schedule_input(date_label: str, scheduled_time: Optional[str] = None) -> tuple[datetime, str]:
    """Parse date + time input and enforce strict present/future scheduling."""
    raw = (date_label or "").strip()
    date_match = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", raw)
    if not date_match:
        raise HTTPException(
            status_code=400,
            detail="Please provide a valid date in YYYY-MM-DD format."
        )

    year, month, day = int(date_match.group(1)), int(date_match.group(2)), int(date_match.group(3))
    try:
        target_date = datetime(year, month, day).date()
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid calendar date selected.")

    time_source = (scheduled_time or "").strip() or raw
    time_match = re.search(r"\b(\d{1,2}):(\d{2})\b", time_source)
    has_explicit_time = bool(time_match)
    if has_explicit_time:
        hh, mm = int(time_match.group(1)), int(time_match.group(2))
        if not (0 <= hh <= 23 and 0 <= mm <= 59):
            raise HTTPException(status_code=400, detail="Invalid time value. Use HH:MM (00:00–23:59).")
        target_t = dt_time(hh, mm)
    else:
        target_t = dt_time(18, 0)

    now = datetime.now()
    if target_date < now.date():
        raise HTTPException(
            status_code=400,
            detail=f"Cannot schedule for a past date ({target_date.isoformat()}). Select today or a future date."
        )

    if target_date == now.date() and not has_explicit_time:
        raise HTTPException(
            status_code=400,
            detail=f"When scheduling for today, pick a time after {now.strftime('%H:%M')}."
        )

    target_dt = datetime.combine(target_date, target_t)
    if target_dt <= now:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot schedule in the past ({target_dt.strftime('%Y-%m-%d %H:%M')}). Choose a time after {now.strftime('%H:%M')}."
        )

    return target_dt, target_dt.strftime("%Y-%m-%d %H:%M")


@app.get("/api/calendar")
def get_calendar():
    episodes = episode_service.get_all_episodes()
    now = datetime.now()
    scheduled_eps = [
        e for e in episodes
        if e.get("status") != "published"
        and e.get("scheduled_date")
        and e.get("scheduled_date") not in ("Unscheduled", "TBD")
    ]
    unscheduled_eps = [
        e for e in episodes
        if e.get("status") != "published"
        and (not e.get("scheduled_date") or e.get("scheduled_date") in ("Unscheduled", "TBD"))
    ]
    return {
        "cycle": now.strftime("%B %Y"),
        "cadence": "Mon · Wed · Fri",
        "optimal_slot": "18:00",
        "now_iso": now.strftime("%Y-%m-%d %H:%M"),
        "scheduled_count": len(scheduled_eps),
        "unscheduled_count": len(unscheduled_eps),
        "slots_filled": f"{len(scheduled_eps)} scheduled · {len(unscheduled_eps)} unscheduled",
        "episodes": episodes,
    }


@app.post("/api/calendar/assign")
def assign_calendar_slot(payload: Dict[str, Any]):
    episode_id = payload.get("episode_id")
    if not episode_id:
        raise HTTPException(status_code=400, detail="episode_id is required")
    ep = episode_service.get_episode_by_id(episode_id)
    if not ep:
        raise HTTPException(status_code=404, detail="Episode not found")

    date_label = payload.get("date_label", "")
    scheduled_time = payload.get("scheduled_time")
    raw_utc = str(payload.get("scheduled_at_utc") or "").strip()

    sched_utc_iso: Optional[str] = None
    if raw_utc:
        try:
            utc_dt = datetime.fromisoformat(raw_utc.replace("Z", "+00:00"))
            if utc_dt.tzinfo is None:
                utc_dt = utc_dt.replace(tzinfo=timezone.utc)
            utc_dt = utc_dt.astimezone(timezone.utc)
            if utc_dt <= datetime.now(timezone.utc) - timedelta(seconds=60):
                raise HTTPException(status_code=400, detail="Cannot schedule in the past. Choose a future date and time.")
            sched_utc_iso = utc_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid scheduled_at_utc timestamp.")

        d_match = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", date_label or "")
        t_match = re.search(r"\b(\d{1,2}):(\d{2})\b", (scheduled_time or date_label or ""))
        if not d_match:
            raise HTTPException(status_code=400, detail="Please provide a valid date in YYYY-MM-DD format.")
        hh = int(t_match.group(1)) if t_match else 18
        mm = int(t_match.group(2)) if t_match else 0
        normalized_slot = f"{int(d_match.group(1)):04d}-{int(d_match.group(2)):02d}-{int(d_match.group(3)):02d} {hh:02d}:{mm:02d}"
    else:
        target_dt, normalized_slot = _parse_schedule_input(date_label, scheduled_time)
        sched_utc_iso = target_dt.astimezone().astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    auto_upload = bool(payload.get("auto_upload", True))
    auto_priv = str(payload.get("auto_upload_privacy") or "public").lower().strip()
    if auto_priv not in ("public", "unlisted", "private"):
        auto_priv = "public"

    updated = episode_service.update_episode(episode_id, {
        "scheduled_date": normalized_slot,
        "scheduled_at_utc": sched_utc_iso,
        "auto_upload": auto_upload,
        "auto_upload_privacy": auto_priv,
        "auto_upload_error": None,
        "auto_upload_last_attempt_ts": None,
        "status": "scheduled",
        "stage": "Scheduled for Release"
    })
    return {"status": "success", "episode": updated}


@app.post("/api/calendar/unassign")
def unassign_calendar_slot(payload: Dict[str, Any]):
    episode_id = payload.get("episode_id")
    if not episode_id:
        raise HTTPException(status_code=400, detail="episode_id is required")
    ep = episode_service.get_episode_by_id(episode_id)
    if not ep:
        raise HTTPException(status_code=404, detail="Episode not found")

    if ep.get("output_file") or ep.get("progress") == 100:
        next_status, next_stage = "in-assembly", "Ready for Assembly"
    elif int(ep.get("total_prompts") or 0) > 0:
        next_status, next_stage = "media-pending", "Prompts Generated"
    else:
        next_status, next_stage = "draft", "Scripted"

    updated = episode_service.update_episode(episode_id, {
        "scheduled_date": None,
        "scheduled_at_utc": None,
        "auto_upload": False,
        "auto_upload_error": None,
        "auto_upload_last_attempt_ts": None,
        "status": next_status,
        "stage": next_stage,
    })
    return {"status": "success", "episode": updated}


@app.get("/api/cron/status")
def get_cron_status_endpoint():
    return youtube_service.get_cron_status()


@app.api_route("/api/cron/run-scheduled", methods=["GET", "POST"])
async def run_scheduled_cron_endpoint(force: bool = Query(True)):
    return await asyncio.to_thread(youtube_service.process_due_scheduled_uploads, force)

# ----------------- Publish Log API -----------------
@app.get("/api/publish-log")
async def get_publish_log(refresh: bool = Query(False)):
    if refresh:
        return await asyncio.to_thread(youtube_service.refresh_publish_log_stats)
    pub_file = DATA_DIR / "publish_log.json"
    if not pub_file.exists():
        return []
    try:
        with open(pub_file, "r", encoding="utf-8") as pf:
            return json.load(pf)
    except Exception:
        return []

@app.post("/api/publish-log")
async def record_publish_log(payload: Dict[str, Any]):
    episode_id = payload.get("episode_id")
    if not episode_id:
        raise HTTPException(status_code=400, detail="episode_id is required")

    from app.services.json_store import DATA_LOCK, read_json, write_json_atomic
    ep = episode_service.get_episode_by_id(episode_id)
    pub_file = DATA_DIR / "publish_log.json"

    with DATA_LOCK:
        logs = read_json(pub_file, [])
        if not isinstance(logs, list):
            logs = []
        existing_row = next((r for r in logs if r.get("episode_id") == episode_id), None)
        if not ep and not existing_row:
            raise HTTPException(status_code=404, detail="Episode or publish log entry not found")

        url_val = (payload.get("url") or (ep.get("youtube_url") if ep else "") or (existing_row.get("url") if existing_row else "") or "").strip()
        vid_id = (
            youtube_service.extract_youtube_video_id(url_val)
            or (ep.get("youtube_video_id") if ep else None)
            or (existing_row.get("video_id") if existing_row else None)
        )
        entry = {
            "episode_id": episode_id,
            "video_id": vid_id,
            "title": (ep.get("title") if ep else existing_row.get("title", "")) or episode_id,
            "platform": (payload.get("platform") or (existing_row.get("platform") if existing_row else None) or "YouTube Shorts").strip(),
            "date": (payload.get("date") or (ep.get("scheduled_date") if ep else None) or (existing_row.get("date") if existing_row else None) or "").strip(),
            "url": url_val,
            "views": str(payload.get("views") or (existing_row.get("views") if existing_row else "—") or "—").strip() or "—",
            "avg_view_pct": str(payload.get("avg_view_pct") or (existing_row.get("avg_view_pct") if existing_row else "—") or "—").strip() or "—",
        }
        logs = [row for row in logs if row.get("episode_id") != episode_id]
        logs.insert(0, entry)
        write_json_atomic(pub_file, logs)

    purged = False
    if ep:
        purged = episode_service.purge_published_episode_storage(episode_id)

    if vid_id:
        refreshed_logs = await asyncio.to_thread(youtube_service.refresh_publish_log_stats)
        entry = next((r for r in refreshed_logs if r.get("episode_id") == episode_id), entry)

    return {"status": "success", "entry": entry, "purged_storage": purged}


@app.delete("/api/publish-log/{episode_id}")
def delete_publish_log(episode_id: str):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    pub_file = DATA_DIR / "publish_log.json"
    logs = []
    if pub_file.exists():
        try:
            logs = json.loads(pub_file.read_text(encoding="utf-8"))
        except Exception:
            logs = []
    new_logs = [row for row in logs if row.get("episode_id") != episode_id]
    pub_file.write_text(json.dumps(new_logs, indent=2), encoding="utf-8")

    ep = episode_service.get_episode_by_id(episode_id)
    if ep and ep.get("status") == "published":
        if ep.get("scheduled_date"):
            next_status, next_stage = "scheduled", "Scheduled for Release"
        elif ep.get("output_file") or ep.get("progress") == 100:
            next_status, next_stage = "in-assembly", "Ready for Assembly"
        elif int(ep.get("total_prompts") or 0) > 0:
            next_status, next_stage = "media-pending", "Prompts Generated"
        else:
            next_status, next_stage = "draft", "Scripted"
        episode_service.update_episode(episode_id, {"status": next_status, "stage": next_stage})

    return {"status": "success", "removed": len(logs) - len(new_logs)}


@app.get("/api/episodes/{episode_id}/thumbnail")
def get_episode_thumbnail_endpoint(episode_id: str):
    return youtube_service.get_episode_thumbnail_meta(episode_id)

# ----------------- Notifications API (SMTP Email) -----------------
@app.get("/api/notifications/status")
def get_notification_status():
    return email_service.get_email_notification_status()

@app.post("/api/notifications/test-email")
def send_test_email():
    res = email_service.send_test_notification()
    if res.get("status") == "error":
        raise HTTPException(status_code=400, detail=res.get("message"))
    return res

# ----------------- Settings API -----------------
@app.get("/api/settings")
def get_settings(refresh: bool = Query(False)):
    return {
        "voice_markdown": settings_service.get_voice_markdown(),
        "system_status": settings_service.get_system_status(force_refresh=refresh)
    }

@app.put("/api/settings/voice")
def save_voice_settings(payload: Dict[str, Any]):
    content = str(payload.get("voice_markdown") or "")
    saved = settings_service.save_voice_markdown(content)
    return {"status": "success" if saved else "failed"}


# ----------------- Episode Trending Music / Audio Track API -----------------
@app.post("/api/episodes/{episode_id}/music")
async def upload_episode_music(
    episode_id: str,
    file: UploadFile = File(...),
    volume: Optional[float] = Form(None),
):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in assembly_service.AUDIO_EXTS:
        raise HTTPException(status_code=400, detail="Unsupported audio format. Upload MP3, WAV, M4A, AAC, or OGG.")
    contents = await _read_upload_limited(file, MAX_MEDIA_UPLOAD_BYTES, label="audio track")
    try:
        return assembly_service.set_episode_music(episode_id, file.filename or "track.mp3", contents, volume=volume)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.put("/api/episodes/{episode_id}/music/volume")
def update_episode_music_volume(episode_id: str, payload: Dict[str, Any]):
    try:
        vol = float(payload.get("volume", 0.22))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid volume value: {exc}")
    try:
        return assembly_service.set_episode_music_volume(episode_id, vol)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.delete("/api/episodes/{episode_id}/music")
def remove_episode_music(episode_id: str):
    try:
        return assembly_service.clear_episode_music(episode_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/episodes/{episode_id}/music/remix")
async def remix_episode_music_endpoint(episode_id: str):
    res = await asyncio.to_thread(assembly_service.remix_episode_music, episode_id)
    if res.get("status") == "error":
        raise HTTPException(status_code=400, detail=res.get("error_detail") or res.get("message"))
    return res


@app.post("/api/episodes/{episode_id}/edits")
async def apply_episode_video_edits_endpoint(episode_id: str, payload: Dict[str, Any]):
    if payload.get("music_volume") is not None:
        try:
            assembly_service.set_episode_music_volume(episode_id, float(payload["music_volume"]))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=f"Invalid music_volume value: {exc}")
    res = await asyncio.to_thread(assembly_service.apply_episode_video_edits, episode_id, payload)
    if res.get("status") == "error":
        raise HTTPException(status_code=400, detail=res.get("error_detail") or res.get("message"))
    return res


@app.post("/api/episodes/{episode_id}/edits/start")
def start_episode_video_edits_endpoint(episode_id: str, payload: Dict[str, Any]):
    if payload.get("music_volume") is not None:
        try:
            assembly_service.set_episode_music_volume(episode_id, float(payload["music_volume"]))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=f"Invalid music_volume value: {exc}")
    return assembly_service.start_apply_video_edits_background(episode_id, payload)


@app.post("/api/episodes/{episode_id}/source-video")
async def upload_episode_source_video_endpoint(episode_id: str, file: UploadFile = File(...)):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in assembly_service.VIDEO_EXTS:
        raise HTTPException(status_code=400, detail="Unsupported video format. Upload MP4, MOV, WEBM, or MKV.")
    contents = await _read_upload_limited(file, MAX_MEDIA_UPLOAD_BYTES, label="source video")
    try:
        return await asyncio.to_thread(
            assembly_service.replace_episode_source_video,
            episode_id,
            file.filename or "clip.mp4",
            contents,
            True,
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/episodes/{episode_id}/fetch-source-video")
async def fetch_episode_source_video_endpoint(episode_id: str, payload: Optional[Dict[str, Any]] = None):
    body = payload or {}
    try:
        return await asyncio.to_thread(
            trend_service.fetch_video_for_episode,
            episode_id,
            body.get("url"),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/studio/channel-logo")
def get_channel_logo_endpoint():
    return assembly_service.get_channel_logo_info()


@app.get("/api/studio/channel-logo/file")
def get_channel_logo_file_endpoint():
    logo_path = assembly_service._find_channel_logo()
    if not logo_path:
        raise HTTPException(status_code=404, detail="No channel logo uploaded yet.")
    return FileResponse(logo_path, headers={"Cache-Control": "no-store"})


@app.post("/api/studio/channel-logo")
async def upload_channel_logo_endpoint(file: UploadFile = File(...)):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in assembly_service.IMAGE_EXTS:
        raise HTTPException(status_code=400, detail="Unsupported image format. Upload PNG, WEBP, or JPG.")
    contents = await _read_upload_limited(file, 15 * 1024 * 1024, label="channel logo")
    try:
        return assembly_service.save_channel_logo(file.filename or "channel_logo.png", contents)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/studio/channel-logo")
def delete_channel_logo_endpoint():
    return assembly_service.clear_channel_logo()


@app.post("/api/studio/reset")
def reset_studio_workspace_endpoint():
    return episode_service.reset_workspace_data()


# ----------------- Viral Trend Engine API -----------------
@app.get("/api/trends")
def list_trends():
    store = trend_service.get_trends_store()
    watchlist = trend_service.get_watchlist_config()
    sys_status = settings_service.get_system_status()
    return {
        "last_scan_at": store.get("last_scan_at"),
        "last_scan_note": store.get("last_scan_note"),
        "seen_count": len(store.get("seen_ids") or []),
        "items": store.get("items", []),
        "watchlist": watchlist,
        "capabilities": {
            "yt_dlp_available": sys_status.get("yt_dlp_available", False),
            "youtube_api_configured": sys_status.get("youtube_api_configured", False),
            "gemini_api_configured": sys_status.get("gemini_api_configured", False),
        },
    }


@app.post("/api/trends/scan")
async def scan_trends_endpoint(payload: Optional[Dict[str, Any]] = None):
    force_pop = True if payload is None else bool(payload.get("include_popular", True))
    return await asyncio.to_thread(trend_service.run_trend_scan, force_pop)


@app.post("/api/trends/clear-seen")
def clear_seen_trends_endpoint():
    return trend_service.clear_seen_trend_history()


@app.post("/api/trends/analyze")
async def analyze_trend_endpoint(payload: Dict[str, Any]):
    try:
        return await asyncio.to_thread(
            trend_service.analyze_manual_trend,
            payload.get("url", ""),
            payload.get("title", ""),
            payload.get("audio_cue", ""),
            payload.get("twist_idea", ""),
            payload.get("channel", ""),
            bool(payload.get("fetch_metadata", True)),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/trends/{trend_id}")
def delete_trend_endpoint(trend_id: str):
    if not trend_service.delete_trend_item(trend_id):
        raise HTTPException(status_code=404, detail="Trend item not found")
    return {"status": "success"}


@app.post("/api/trends/{trend_id}/adapt")
async def adapt_trend_endpoint(trend_id: str, payload: Optional[Dict[str, Any]] = None):
    body = payload or {}
    try:
        return await asyncio.to_thread(
            trend_service.adapt_trend_to_script,
            trend_id,
            body.get("creator_twist", ""),
            bool(body.get("use_gemini", True)),
            str(body.get("target_duration") or "45s"),
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.post("/api/trends/{trend_id}/create-episode")
async def create_episode_from_trend_endpoint(trend_id: str, payload: Optional[Dict[str, Any]] = None):
    body = payload or {}
    try:
        return await asyncio.to_thread(
            trend_service.create_episode_from_trend,
            trend_id,
            body.get("creator_twist", ""),
            bool(body.get("auto_extract", True)),
            body.get("script_override"),
            str(body.get("target_duration") or "45s"),
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.post("/api/trends/{trend_id}/direct-edit")
async def direct_edit_trend_endpoint(trend_id: str):
    try:
        return await asyncio.to_thread(trend_service.create_direct_edit_episode_from_trend, trend_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.get("/api/trends/watchlist")
def get_watchlist_endpoint():
    return trend_service.get_watchlist_config()


@app.put("/api/trends/watchlist")
def update_watchlist_endpoint(payload: Dict[str, Any]):
    return trend_service.save_watchlist_config(payload)


# ----------------- YouTube OAuth & One-Click Upload API -----------------
@app.get("/api/youtube/status")
def youtube_status_endpoint():
    return youtube_service.get_oauth_status()


@app.post("/api/youtube/client-secrets")
async def upload_client_secrets_endpoint(file: UploadFile = File(...)):
    raw = await _read_upload_limited(file, MAX_JSON_UPLOAD_BYTES, label="client_secrets.json")
    try:
        return youtube_service.save_client_secrets_bytes(raw)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/youtube/auth/start")
def youtube_auth_start(request: Request):
    explicit_redirect = os.environ.get("YOUTUBE_REDIRECT_URI", "").strip()
    app_base = os.environ.get("APP_BASE_URL", "").strip().rstrip("/")
    if explicit_redirect:
        callback_uri = explicit_redirect
    elif app_base:
        callback_uri = f"{app_base}/api/youtube/auth/callback"
    else:
        callback_uri = str(request.url_for("youtube_auth_callback"))
        fwd_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
        if fwd_proto == "https" and callback_uri.startswith("http://"):
            callback_uri = "https://" + callback_uri[len("http://"):]
    try:
        auth_url = youtube_service.build_auth_url(callback_uri)
        return {"auth_url": auth_url, "callback_uri": callback_uri}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/youtube/auth/callback", name="youtube_auth_callback")
def youtube_auth_callback(state: str = "", code: str = "", error: str = ""):
    if error:
        return HTMLResponse(
            f"<html><body style='font-family:sans-serif;padding:24px;'><h3>YouTube Sign-In Cancelled</h3><p>{html.escape(error)}</p></body></html>",
            status_code=400,
        )
    try:
        status_info = youtube_service.complete_oauth_callback(state, code)
        ch_name = status_info.get("channel_title") or "YouTube Channel"
        return HTMLResponse(
            f"""<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:28px;background:#f1f4f2;color:#1b2e28;">
            <h2>Connected: {html.escape(ch_name)}</h2>
            <p>YouTube auto-upload permission saved cleanly. Returning to YT Shorts...</p>
            <script>
              try {{
                if (window.opener) window.opener.postMessage({{ type: 'yt-oauth-done', channel: {json.dumps(ch_name)} }}, window.location.origin);
              }} catch (e) {{}}
              setTimeout(() => window.close(), 1100);
            </script></body></html>"""
        )
    except Exception as e:
        return HTMLResponse(
            f"<html><body style='font-family:sans-serif;padding:24px;'><h3>OAuth Failed</h3><p>{html.escape(str(e))}</p></body></html>",
            status_code=400,
        )


@app.post("/api/youtube/disconnect")
def youtube_disconnect_endpoint():
    return youtube_service.disconnect_oauth()


@app.get("/api/youtube/cookies/status")
def youtube_cookies_status_endpoint():
    return trend_service.get_youtube_cookies_status()


@app.post("/api/youtube/cookies")
async def upload_youtube_cookies_endpoint(
    request: Request,
    file: Optional[UploadFile] = File(None),
):
    if file is not None:
        raw = await _read_upload_limited(file, MAX_JSON_UPLOAD_BYTES, label="cookies.txt")
        cookies_text = raw.decode("utf-8", errors="ignore")
    else:
        try:
            body = await request.json()
        except Exception:
            body = {}
        cookies_text = str((body or {}).get("cookies_text") or "")
    try:
        return trend_service.save_youtube_cookies_text(cookies_text)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/youtube/cookies")
def delete_youtube_cookies_endpoint():
    return trend_service.clear_youtube_cookies()


@app.post("/api/episodes/{episode_id}/youtube-upload")
async def youtube_upload_episode_endpoint(episode_id: str, payload: Dict[str, Any]):
    try:
        tags_raw = payload.get("tags") or ""
        if isinstance(tags_raw, str):
            tags_list = [t.strip() for t in tags_raw.split(",") if t.strip()]
        elif isinstance(tags_raw, (list, tuple)):
            tags_list = [str(t).strip() for t in tags_raw if str(t).strip()]
        else:
            tags_list = []
        return await asyncio.to_thread(
            youtube_service.upload_episode_short,
            episode_id,
            payload.get("title"),
            payload.get("description"),
            tags_list,
            payload.get("privacy_status", "public"),
            payload.get("publish_at_utc"),
            payload.get("category_id", "22"),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"YouTube upload error: {str(e)}")


# ----------------- Cartoon & Image Story Studio API -----------------
@app.get("/api/story-studio/series")
def list_story_series_endpoint():
    return {
        "items": story_studio_service.list_story_series(),
        "categories": list(story_studio_service.STORY_CATEGORIES),
        "styles": [
            {"key": k, "label": k.replace("_", " ").title(), "description": v}
            for k, v in story_studio_service.ALLOWED_STORY_STYLES.items()
        ],
    }


@app.post("/api/story-studio/series")
async def create_story_series_endpoint(payload: Dict[str, Any]):
    try:
        forced_raw = payload.get("forced_parts", 0)
        forced_parts = int(forced_raw) if str(forced_raw).isdigit() else 0
        return await asyncio.to_thread(
            story_studio_service.create_story_series,
            str(payload.get("topic") or ""),
            str(payload.get("style_key") or "2d_cartoon"),
            str(payload.get("target_duration") or "45s"),
            forced_parts,
            str(payload.get("custom_angle") or ""),
            str(payload.get("category") or ""),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to plan story series: {str(e)}")


@app.put("/api/story-studio/series/{series_id}")
def update_story_series_endpoint(series_id: str, payload: Dict[str, Any]):
    try:
        return story_studio_service.update_story_series_meta(series_id, payload or {})
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.delete("/api/story-studio/series/{series_id}")
def delete_story_series_endpoint(series_id: str):
    if not story_studio_service.delete_story_series(series_id):
        raise HTTPException(status_code=404, detail="Series not found")
    return {"status": "success"}


@app.get("/api/story-studio/episodes/{episode_id}/config")
def get_story_episode_config_endpoint(episode_id: str):
    return story_studio_service.get_episode_story_config(episode_id)


@app.put("/api/story-studio/episodes/{episode_id}/config")
def save_story_episode_config_endpoint(episode_id: str, payload: Dict[str, Any]):
    return story_studio_service.save_episode_story_config(episode_id, payload or {})


@app.put("/api/story-studio/episodes/{episode_id}/packaging")
def save_story_episode_packaging_endpoint(episode_id: str, payload: Dict[str, Any]):
    try:
        return story_studio_service.update_story_packaging(episode_id, payload or {})
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.post("/api/story-studio/episodes/{episode_id}/ai-refine")
async def ai_refine_story_part_endpoint(episode_id: str, payload: Dict[str, Any]):
    try:
        return await asyncio.to_thread(
            story_studio_service.refine_story_part_with_gemini,
            episode_id,
            str(payload.get("instruction") or ""),
            str(payload.get("target_scope") or "auto"),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Gemini refinement failed: {str(e)}")


@app.post("/api/story-studio/episodes/{episode_id}/images")
async def upload_story_images_endpoint(
    episode_id: str,
    files: List[UploadFile] = File(...),
    replace: bool = Form(False),
):
    pairs: List[Tuple[str, bytes]] = []
    for f in files:
        raw = await _read_upload_limited(f, 35 * 1024 * 1024, label=f.filename or "image")
        pairs.append((f.filename or "beat.png", raw))
    try:
        return await asyncio.to_thread(story_studio_service.save_story_images, episode_id, pairs, replace)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/story-studio/episodes/{episode_id}/images/{filename}")
def delete_story_image_endpoint(episode_id: str, filename: str):
    return story_studio_service.delete_story_image(episode_id, filename)


@app.post("/api/story-studio/episodes/{episode_id}/voice")
async def upload_story_voice_endpoint(episode_id: str, file: UploadFile = File(...)):
    raw = await _read_upload_limited(file, 80 * 1024 * 1024, label="voiceover audio")
    try:
        return await asyncio.to_thread(story_studio_service.save_story_voice, episode_id, file.filename or "voice.mp3", raw)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/story-studio/episodes/{episode_id}/thumbnail")
async def upload_story_thumbnail_endpoint(episode_id: str, file: UploadFile = File(...)):
    raw = await _read_upload_limited(file, 25 * 1024 * 1024, label="thumbnail image")
    try:
        return await asyncio.to_thread(story_studio_service.save_story_thumbnail, episode_id, file.filename or "thumb.png", raw)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/story-studio/episodes/{episode_id}/build")
def build_story_video_endpoint(episode_id: str):
    try:
        return story_studio_service.start_build_story_video_background(episode_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
