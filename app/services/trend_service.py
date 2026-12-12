import base64
import hashlib
import importlib.util
import json
import logging
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests

from app.services import assembly_service, email_service, episode_service, prompt_extractor, script_service
from app.services.json_store import DATA_LOCK, read_json, write_json_atomic

logger = logging.getLogger("yt_shorts.trends")

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / "data"
EPISODES_DIR = BASE_DIR / "episodes"
EPISODES_FILE = DATA_DIR / "episodes.json"
TRENDS_FILE = DATA_DIR / "trends.json"
WATCHLIST_FILE = DATA_DIR / "watchlist.json"
SKILLS_DIR = BASE_DIR / ".agents" / "skills"
HOOKS_JSON = SKILLS_DIR / "yt-script" / "hooks.json"
SWIPE_PY = SKILLS_DIR / "yt-viral" / "swipe.py"
VOICE_MD_FILE = BASE_DIR / ".agents" / "youtube" / "voice.md"
COOKIES_FILE = DATA_DIR / "youtube_cookies.txt"
_CLOUD_SECRETS_COOKIES = Path("/etc/secrets/youtube_cookies.txt")

DEFAULT_WATCHLIST: Dict[str, Any] = {
    "region": "IN",
    "min_multiple": 2.0,
    "alert_min_multiple": 2.5,
    "auto_scan_hours": 0,
    "display_limit": 20,
    "email_alerts": True,
    "channels": [],
    "queries": [
        "trending shorts remix song",
        "viral meme edit shorts",
        "trending indian shorts",
        "viral storytelling shorts"
    ]
}


def is_real_api_key(val: Optional[str]) -> bool:
    """Return True only when an env var looks like a real key (not a template placeholder)."""
    return script_service._is_real_key(val or "")


def _now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _load_hooks_catalog() -> List[Dict[str, Any]]:
    if not HOOKS_JSON.exists():
        return []
    try:
        return json.loads(HOOKS_JSON.read_text(encoding="utf-8")).get("hooks", [])
    except Exception:
        return []


def classify_hook_formula(title: str) -> Tuple[str, str]:
    """Match a title against hooks.json formulas and return (name, shape)."""
    hooks = _load_hooks_catalog()
    best_count = 0
    best_hook: Optional[Dict[str, Any]] = None
    for h in hooks:
        hits = sum(1 for pat in h.get("match", []) if re.search(pat, title or "", re.I))
        if hits > best_count:
            best_count = hits
            best_hook = h
    if best_hook:
        return best_hook.get("name", "Unclassified"), best_hook.get("shape", "")
    return "Pattern / Visual Hook", "Opens mid-action or on a striking contrast that stops the scroll inside 2 seconds."


def _trend_id_from_key(raw: str) -> str:
    digest = hashlib.sha1(raw.encode("utf-8", errors="ignore")).hexdigest()[:12]
    return f"tr_{digest}"


def _read_voice_summary(max_chars: int = 2600) -> str:
    if VOICE_MD_FILE.exists():
        return VOICE_MD_FILE.read_text(encoding="utf-8").strip()[:max_chars]
    return "Warm, grounded storyteller cadence; concise visual beats; no clickbait openers."


def get_watchlist_config() -> Dict[str, Any]:
    with DATA_LOCK:
        cfg = read_json(WATCHLIST_FILE, None)
        if isinstance(cfg, dict):
            merged = dict(DEFAULT_WATCHLIST)
            merged.update(cfg)
            return merged
        write_json_atomic(WATCHLIST_FILE, DEFAULT_WATCHLIST)
        return dict(DEFAULT_WATCHLIST)


def save_watchlist_config(updates: Dict[str, Any]) -> Dict[str, Any]:
    with DATA_LOCK:
        cfg = get_watchlist_config()
        for key in ("region", "min_multiple", "alert_min_multiple", "auto_scan_hours", "display_limit", "email_alerts", "channels", "queries"):
            if key in updates and updates[key] is not None:
                cfg[key] = updates[key]
        cfg["region"] = re.sub(r"[^A-Z]", "", str(cfg.get("region") or "IN").upper())[:2] or "IN"
        try:
            cfg["min_multiple"] = max(1.1, min(50.0, float(cfg.get("min_multiple") or 2.0)))
        except (TypeError, ValueError):
            cfg["min_multiple"] = 2.0
        try:
            cfg["alert_min_multiple"] = max(1.2, min(50.0, float(cfg.get("alert_min_multiple") or 2.5)))
        except (TypeError, ValueError):
            cfg["alert_min_multiple"] = 2.5
        try:
            cfg["auto_scan_hours"] = max(0, min(168, int(cfg.get("auto_scan_hours") or 0)))
        except (TypeError, ValueError):
            cfg["auto_scan_hours"] = 0
        try:
            raw_dl = int(cfg.get("display_limit") if cfg.get("display_limit") is not None else 20)
            cfg["display_limit"] = 0 if raw_dl <= 0 else max(5, min(100, raw_dl))
        except (TypeError, ValueError):
            cfg["display_limit"] = 20
        cfg["email_alerts"] = bool(cfg.get("email_alerts", True))
        if not isinstance(cfg.get("channels"), list):
            cfg["channels"] = []
        if not isinstance(cfg.get("queries"), list):
            cfg["queries"] = list(DEFAULT_WATCHLIST["queries"])
        write_json_atomic(WATCHLIST_FILE, cfg)
        return cfg


def get_trends_store() -> Dict[str, Any]:
    with DATA_LOCK:
        data = read_json(TRENDS_FILE, None)
        if isinstance(data, dict) and isinstance(data.get("items"), list):
            if not isinstance(data.get("seen_ids"), list):
                data["seen_ids"] = []
            return data
        default_store = {"last_scan_at": None, "last_scan_note": "No scan run yet", "seen_ids": [], "items": []}
        write_json_atomic(TRENDS_FILE, default_store)
        return default_store


def save_trends_store(store: Dict[str, Any]) -> None:
    with DATA_LOCK:
        write_json_atomic(TRENDS_FILE, store)


def _canonical_video_key(item: Dict[str, Any]) -> str:
    url = str(item.get("url") or "").strip()
    if url:
        for pat in (
            r"youtube\.com/shorts/([A-Za-z0-9_-]{11})",
            r"[?&]v=([A-Za-z0-9_-]{11})",
            r"youtu\.be/([A-Za-z0-9_-]{11})",
        ):
            m = re.search(pat, url, re.I)
            if m:
                return f"yt:{m.group(1)}"
        return f"url:{url.lower()}"
    return str(item.get("id") or _trend_id_from_key(str(item.get("title") or "")))


def clear_seen_trend_history() -> Dict[str, Any]:
    with DATA_LOCK:
        store = get_trends_store()
        cleared = len(store.get("seen_ids") or [])
        store["seen_ids"] = []
        save_trends_store(store)
        return {"status": "success", "cleared_count": cleared}


def _find_yt_dlp_cmd() -> Optional[List[str]]:
    if importlib.util.find_spec("yt_dlp") is not None:
        return [sys.executable, "-m", "yt_dlp"]
    exe = shutil.which("yt-dlp")
    if exe:
        return [exe]
    return None


def _parse_version_tuple(raw: str) -> Tuple[int, ...]:
    nums = re.findall(r"\d+", raw or "")
    return tuple(int(x) for x in nums[:3])


def _is_supported_js_runtime(rt: str, exe: str) -> bool:
    """Ensure detected JS runtime meets yt-dlp's minimum version (e.g. Node >= 22, Deno >= 2.3)."""
    min_versions = {
        "deno": (2, 3, 0),
        "node": (22, 0, 0),
        "bun": (1, 2, 11),
    }
    if rt not in min_versions:
        return True
    try:
        proc = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=5)
        ver = _parse_version_tuple((proc.stdout or "") + " " + (proc.stderr or ""))
        return bool(ver) and ver >= min_versions[rt]
    except Exception:
        return False


def _find_js_runtime_arg() -> Optional[str]:
    """Locate a supported JS runtime (deno/node>=22/bun/quickjs) for yt-dlp EJS challenge solving."""
    for rt in ("deno", "node", "bun", "quickjs"):
        exe = shutil.which(rt)
        if exe and _is_supported_js_runtime(rt, exe):
            return f"{rt}:{exe}"
    return None


def _decode_cookies_env() -> str:
    email_service._load_env_vars()
    raw_txt = os.environ.get("YOUTUBE_COOKIES_TXT", "").strip()
    if raw_txt:
        return raw_txt.replace("\\n", "\n")
    raw_b64 = os.environ.get("YOUTUBE_COOKIES_B64", "").strip()
    if raw_b64:
        try:
            return base64.b64decode(raw_b64).decode("utf-8", errors="ignore").strip()
        except Exception:
            return ""
    return ""


def _get_youtube_cookies_path() -> Optional[Path]:
    """Return path to a usable Netscape cookies.txt file if configured locally or in cloud env."""
    if COOKIES_FILE.exists():
        try:
            if COOKIES_FILE.read_text(encoding="utf-8", errors="ignore").strip():
                return COOKIES_FILE
        except OSError:
            pass

    env_cookies = _decode_cookies_env()
    if env_cookies:
        try:
            COOKIES_FILE.parent.mkdir(parents=True, exist_ok=True)
            COOKIES_FILE.write_text(env_cookies + "\n", encoding="utf-8")
            return COOKIES_FILE
        except OSError:
            pass

    if _CLOUD_SECRETS_COOKIES.exists():
        try:
            if _CLOUD_SECRETS_COOKIES.read_text(encoding="utf-8", errors="ignore").strip():
                return _CLOUD_SECRETS_COOKIES
        except OSError:
            pass
    return None


def get_youtube_cookies_status() -> Dict[str, Any]:
    path = _get_youtube_cookies_path()
    line_count = 0
    has_auth_cookie = False
    auth_names = {"LOGIN_INFO", "SID", "SAPISID", "HSID", "SSID", "__Secure-1PSID", "__Secure-3PSID", "__Secure-1PAPISID"}
    if path and path.exists():
        try:
            for ln in path.read_text(encoding="utf-8", errors="ignore").splitlines():
                s = ln.strip()
                if not s or s.startswith("#"):
                    continue
                line_count += 1
                parts = s.split("\t")
                if len(parts) >= 6 and parts[5].strip() in auth_names:
                    has_auth_cookie = True
        except OSError:
            line_count = 0
    return {
        "configured": bool(path and line_count > 0),
        "cookie_entries": line_count,
        "authenticated": has_auth_cookie,
        "source": "env/secret" if path == _CLOUD_SECRETS_COOKIES else ("cookies_file" if path else None),
        "js_runtime": _find_js_runtime_arg(),
    }


def save_youtube_cookies_text(raw_text: str) -> Dict[str, Any]:
    cleaned = (raw_text or "").replace("\r\n", "\n").strip()
    if not cleaned:
        raise ValueError("Cookies content is empty. Export Netscape cookies.txt from a logged-in browser first.")
    cookie_rows = [
        ln for ln in cleaned.splitlines()
        if ln.strip() and not ln.strip().startswith("#") and "\t" in ln
    ]
    if not cookie_rows:
        raise ValueError("Invalid cookies format. Upload or paste a Netscape-format cookies.txt file (tab-separated rows).")
    if not cleaned.startswith("#"):
        cleaned = "# Netscape HTTP Cookie File\n" + cleaned
    with DATA_LOCK:
        COOKIES_FILE.parent.mkdir(parents=True, exist_ok=True)
        COOKIES_FILE.write_text(cleaned + "\n", encoding="utf-8")
    return get_youtube_cookies_status()


def clear_youtube_cookies() -> Dict[str, Any]:
    with DATA_LOCK:
        if COOKIES_FILE.exists():
            try:
                COOKIES_FILE.unlink()
            except OSError:
                pass
    return get_youtube_cookies_status()


def _yt_dlp_common_args(include_cookies: bool = True) -> List[str]:
    args: List[str] = ["--force-ipv4"]
    js_rt = _find_js_runtime_arg()
    if js_rt:
        args += ["--js-runtimes", js_rt]
    if include_cookies:
        cookies_path = _get_youtube_cookies_path()
        if cookies_path:
            args += ["--cookies", str(cookies_path)]
    return args


def _parse_iso_duration_sec(iso_dur: str) -> int:
    m = re.match(r"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", str(iso_dur or ""))
    if not m:
        return 0
    return int(m.group(1) or 0) * 3600 + int(m.group(2) or 0) * 60 + int(m.group(3) or 0)


def _detect_audio_cue(title: str, track: str = "", artist: str = "", description: str = "") -> str:
    if track:
        return f"{track} — {artist}".strip(" —") if artist else track
    combined = f"{title} {description}"
    music_hint = re.search(r"(?:song|audio|bgm|music|track|remix)\s*[:\-]\s*([^\n|]{3,50})", combined, re.I)
    if music_hint:
        return music_hint.group(1).strip()
    if any(k in title.lower() for k in ("remix", "song", "bgm", "mashup", "edit", "trend")):
        return "Trending Song / Synced Rhythm Cut"
    return "Original Narration + Subtle Beat"


def _fetch_youtube_most_popular(region: str = "IN", limit: int = 25) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Fetch trending public YouTube videos across top viral categories via API key if set, else yt-dlp."""
    email_service._load_env_vars()
    raw_yt_key = os.environ.get("YOUTUBE_API_KEY", "").strip()
    yt_key = raw_yt_key if is_real_api_key(raw_yt_key) else ""
    items: List[Dict[str, Any]] = []
    notes: List[str] = []

    if yt_key:
        try:
            seen_ids = set()
            # Scan Overall + Music (10) + Comedy (23) + Entertainment (24) to capture broad & audio trends
            for cat_id, cat_label in ((None, "All"), ("10", "Music"), ("23", "Comedy"), ("24", "Entertainment")):
                params: Dict[str, Any] = {
                    "part": "snippet,statistics,contentDetails",
                    "chart": "mostPopular",
                    "regionCode": region,
                    "maxResults": 18 if cat_id else min(25, limit),
                    "key": yt_key,
                }
                if cat_id:
                    params["videoCategoryId"] = cat_id
                resp = requests.get(
                    "https://www.googleapis.com/youtube/v3/videos",
                    params=params,
                    timeout=12,
                )
                if not resp.ok:
                    if not items:
                        notes.append(f"YouTube API HTTP {resp.status_code} — using public yt-dlp fallback")
                    break
                data = resp.json()
                for row in data.get("items", []):
                    vid_id = row.get("id", "")
                    if not vid_id or vid_id in seen_ids:
                        continue
                    seen_ids.add(vid_id)
                    snip = row.get("snippet", {})
                    stats = row.get("statistics", {})
                    title = snip.get("title", "")
                    dur = _parse_iso_duration_sec(row.get("contentDetails", {}).get("duration", ""))
                    views = int(stats.get("viewCount") or 0)
                    formula, shape = classify_hook_formula(title)
                    thumbs = snip.get("thumbnails", {})
                    thumb_url = (thumbs.get("high") or thumbs.get("medium") or thumbs.get("default") or {}).get("url")
                    url = f"https://www.youtube.com/shorts/{vid_id}" if (0 < dur <= 65) else f"https://www.youtube.com/watch?v={vid_id}"
                    items.append({
                        "id": _trend_id_from_key(f"yt_pop:{vid_id}"),
                        "source": "youtube_most_popular",
                        "channel": snip.get("channelTitle", "YouTube Trending"),
                        "title": title,
                        "url": url,
                        "views": views,
                        "channel_median": views,
                        "multiple": 2.4 if (0 < dur <= 65) else 1.8,
                        "duration_sec": dur,
                        "formula": formula,
                        "why_it_worked": shape or f"Charting in {region} ({cat_label}) — live YouTube trending velocity.",
                        "audio_cue": _detect_audio_cue(title, description=snip.get("description", "")),
                        "remix_format": "Trend Velocity Remix (Keep core reveal + adapt visual setup)",
                        "thumbnail": thumb_url,
                        "discovered_at": _now_iso(),
                        "alerted": False,
                    })
            if items:
                notes.append(f"YouTube API mostPopular ({region}): {len(items)} videos across All/Music/Comedy/Entertainment")
                return items, notes
        except Exception as e:
            notes.append(f"YouTube API error ({e}) — using public yt-dlp fallback")

    yt_dlp = _find_yt_dlp_cmd()
    if not yt_dlp:
        notes.append("Neither YOUTUBE_API_KEY nor yt-dlp available for YouTube trending scan")
        return items, notes

    try:
        proc = subprocess.run(
            [*yt_dlp, *_yt_dlp_common_args(), "--flat-playlist", "--playlist-end", str(limit), "-J", "https://www.youtube.com/feed/trending"],
            capture_output=True,
            text=True,
            timeout=25,
        )
        if proc.returncode == 0 and proc.stdout.strip().startswith("{"):
            payload = json.loads(proc.stdout)
            for ent in payload.get("entries", [])[:limit]:
                if not ent or not ent.get("title"):
                    continue
                vid_id = ent.get("id", "")
                title = ent.get("title", "")
                views = int(ent.get("view_count") or 0)
                dur = int(ent.get("duration") or 0)
                formula, shape = classify_hook_formula(title)
                url = ent.get("url") or (f"https://www.youtube.com/watch?v={vid_id}" if vid_id else "")
                if url and not url.startswith("http"):
                    url = f"https://www.youtube.com/watch?v={url}"
                items.append({
                    "id": _trend_id_from_key(f"yt_pop:{vid_id or title}"),
                    "source": "youtube_most_popular",
                    "channel": ent.get("channel") or ent.get("uploader") or "YouTube Trending",
                    "title": title,
                    "url": url,
                    "views": views,
                    "channel_median": views,
                    "multiple": 2.0,
                    "duration_sec": dur,
                    "formula": formula,
                    "why_it_worked": shape or "Charting on public YouTube Trending feed.",
                    "audio_cue": _detect_audio_cue(title),
                    "remix_format": "Trending Wave Adaptation (Mirror pacing & visual hook)",
                    "thumbnail": ent.get("thumbnail"),
                    "discovered_at": _now_iso(),
                    "alerted": False,
                })
            notes.append(f"yt-dlp Trending ({region}): {len(items)} items")
    except Exception as e:
        notes.append(f"yt-dlp Trending skipped: {str(e)[:120]}")

    return items, notes


def _run_swipe_outlier_ranker(collected: List[Dict[str, Any]], min_multiple: float) -> List[Dict[str, Any]]:
    """Run .agents/skills/yt-viral/swipe.py on collected videos, with in-process fallback."""
    if not collected:
        return []

    if SWIPE_PY.exists():
        import tempfile
        try:
            with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as tmp:
                json.dump(collected, tmp)
                tmp_path = tmp.name
            try:
                proc = subprocess.run(
                    [sys.executable, str(SWIPE_PY), tmp_path, "--min", str(min_multiple), "--json"],
                    capture_output=True,
                    text=True,
                    timeout=15,
                )
                if proc.returncode == 0 and proc.stdout.strip().startswith("{"):
                    data = json.loads(proc.stdout)
                    return data.get("outliers", [])
            finally:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
        except Exception:
            pass

    by_ch: Dict[str, List[Dict[str, Any]]] = {}
    for row in collected:
        by_ch.setdefault(row.get("channel", "?"), []).append(row)

    out: List[Dict[str, Any]] = []
    for ch, vids in by_ch.items():
        if len(vids) < 4:
            continue
        views = [float(v.get("views") or 0) for v in vids]
        med = statistics.median(views) if views else 0
        if med <= 0:
            continue
        for v in vids:
            mult = float(v.get("views") or 0) / med
            if mult >= min_multiple:
                formula, _ = classify_hook_formula(v.get("title", ""))
                out.append({
                    "channel": ch,
                    "title": v.get("title", ""),
                    "views": int(v.get("views") or 0),
                    "median": int(med),
                    "multiple": round(mult, 2),
                    "formula": formula,
                    "url": v.get("url", ""),
                })
    out.sort(key=lambda r: -r["multiple"])
    return out


def _scan_watchlist_and_queries(cfg: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Collect public videos for monitored channels & niche queries via yt-dlp."""
    yt_dlp = _find_yt_dlp_cmd()
    discovered: List[Dict[str, Any]] = []
    notes: List[str] = []

    if not yt_dlp:
        notes.append("yt-dlp not found — install yt-dlp to scan watchlist creators & niche search")
        return discovered, notes

    collected_for_swipe: List[Dict[str, Any]] = []
    url_meta_map: Dict[str, Dict[str, Any]] = {}

    for ch in cfg.get("channels", [])[:15]:
        if not isinstance(ch, dict):
            continue
        ch_url = str(ch.get("url") or "").strip()
        ch_name = str(ch.get("name") or ch_url).strip()
        if not ch_url:
            continue
        if ch_url.startswith("@"):
            ch_url = f"https://www.youtube.com/{ch_url}"
        if not ch_url.lower().startswith(("http://", "https://")):
            notes.append(f"Watchlist {ch_name}: skipped invalid URL")
            continue
        target_urls = [ch_url.rstrip("/") + "/shorts", ch_url] if "@" in ch_url and "/shorts" not in ch_url else [ch_url]
        entries: List[Dict[str, Any]] = []
        for target in target_urls:
            try:
                proc = subprocess.run(
                    [*yt_dlp, *_yt_dlp_common_args(), "--flat-playlist", "--playlist-end", "14", "-J", "--", target],
                    capture_output=True,
                    text=True,
                    timeout=25,
                )
                if proc.returncode == 0 and proc.stdout.strip().startswith("{"):
                    entries = json.loads(proc.stdout).get("entries", []) or []
                    if entries:
                        break
            except Exception:
                continue

        kept = 0
        for ent in entries:
            if not ent or not ent.get("title"):
                continue
            vid_id = ent.get("id", "")
            vurl = ent.get("url") or (f"https://www.youtube.com/watch?v={vid_id}" if vid_id else "")
            if vurl and not vurl.startswith("http"):
                vurl = f"https://www.youtube.com/watch?v={vurl}"
            views = int(ent.get("view_count") or 0)
            dur = int(ent.get("duration") or 0)
            collected_for_swipe.append({
                "channel": ch_name,
                "title": ent.get("title", ""),
                "views": views,
                "url": vurl,
                "duration": dur,
            })
            url_meta_map[vurl] = {"duration_sec": dur, "thumbnail": ent.get("thumbnail")}
            kept += 1
        notes.append(f"Watchlist {ch_name}: {kept} clips sampled")

    outliers = _run_swipe_outlier_ranker(collected_for_swipe, float(cfg.get("min_multiple") or 2.0))
    for o in outliers:
        vurl = o.get("url", "")
        meta = url_meta_map.get(vurl, {})
        formula_name, shape = classify_hook_formula(o.get("title", ""))
        discovered.append({
            "id": _trend_id_from_key(f"outlier:{vurl or o.get('title')}"),
            "source": "watchlist_outlier",
            "channel": o.get("channel", ""),
            "title": o.get("title", ""),
            "url": vurl,
            "views": int(o.get("views") or 0),
            "channel_median": int(o.get("median") or 0),
            "multiple": float(o.get("multiple") or 1.0),
            "duration_sec": int(meta.get("duration_sec") or 0),
            "formula": o.get("formula") or formula_name,
            "why_it_worked": f"Outperformed creator median by {o.get('multiple')}x ({shape or 'strong hook structure'}).",
            "audio_cue": _detect_audio_cue(o.get("title", "")),
            "remix_format": "Outlier Blueprint (Replicate opening beat & tension arc in your niche)",
            "thumbnail": meta.get("thumbnail"),
            "discovered_at": _now_iso(),
            "alerted": False,
        })

    # Niche search queries (discover cross-channel breakout themes & audio trends)
    for query in cfg.get("queries", [])[:4]:
        q_clean = str(query or "").strip()
        if not q_clean:
            continue
        try:
            proc = subprocess.run(
                [*yt_dlp, *_yt_dlp_common_args(), "--flat-playlist", "--playlist-end", "8", "-J", f"ytsearch8:{q_clean}"],
                capture_output=True,
                text=True,
                timeout=22,
            )
            if proc.returncode == 0 and proc.stdout.strip().startswith("{"):
                entries = json.loads(proc.stdout).get("entries", []) or []
                valid = [e for e in entries if e and e.get("title") and int(e.get("view_count") or 0) > 0]
                if not valid:
                    continue
                med = statistics.median([float(e.get("view_count") or 0) for e in valid])
                for ent in sorted(valid, key=lambda x: -int(x.get("view_count") or 0))[:3]:
                    views = int(ent.get("view_count") or 0)
                    mult = round(views / med, 2) if med > 0 else 1.5
                    vid_id = ent.get("id", "")
                    vurl = ent.get("url") or (f"https://www.youtube.com/watch?v={vid_id}" if vid_id else "")
                    if vurl and not vurl.startswith("http"):
                        vurl = f"https://www.youtube.com/watch?v={vurl}"
                    title = ent.get("title", "")
                    formula, shape = classify_hook_formula(title)
                    discovered.append({
                        "id": _trend_id_from_key(f"search:{vurl or title}"),
                        "source": "niche_search",
                        "channel": ent.get("channel") or ent.get("uploader") or f"Search: {q_clean}",
                        "title": title,
                        "url": vurl,
                        "views": views,
                        "channel_median": int(med),
                        "multiple": mult,
                        "duration_sec": int(ent.get("duration") or 0),
                        "formula": formula,
                        "why_it_worked": shape or f"Top result for '{q_clean}' ({mult}x search cohort median).",
                        "audio_cue": _detect_audio_cue(title),
                        "remix_format": "90% Core Trend + 10% Creator Twist (Same audio/hook vibe, fresh visual story)",
                        "thumbnail": ent.get("thumbnail"),
                        "discovered_at": _now_iso(),
                        "alerted": False,
                    })
                notes.append(f"Search '{q_clean}': sampled {len(valid)} clips")
        except Exception as e:
            notes.append(f"Search '{q_clean}' skipped: {str(e)[:80]}")

    return discovered, notes


def _is_short_item(item: Dict[str, Any]) -> bool:
    dur = int(item.get("duration_sec") or 0)
    url = str(item.get("url") or "").lower()
    return (0 < dur <= 65) or "/shorts/" in url


def _dispatch_breakout_email_if_needed(store: Dict[str, Any], cfg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if not cfg.get("email_alerts", True):
        return None
    notif_status = email_service.get_email_notification_status()
    if not notif_status.get("configured"):
        return None

    min_alert = float(cfg.get("alert_min_multiple") or 2.5)
    candidates = [
        item for item in store.get("items", [])
        if not item.get("alerted")
        and item.get("source") in ("watchlist_outlier", "youtube_most_popular", "niche_search")
        and (
            float(item.get("multiple") or 0) >= min_alert
            or int(item.get("views") or 0) >= 5_000_000
        )
    ]
    if not candidates:
        return None

    candidates.sort(key=lambda x: (-float(x.get("multiple") or 0), -int(x.get("views") or 0)))
    top = candidates[:5]
    lines = [
        f"YT Shorts Trend Radar spotted {len(candidates)} breakout short(s) above {min_alert}x:",
        "",
    ]
    for idx, t in enumerate(top, start=1):
        lines.append(
            f"{idx}. [{t.get('multiple', 0)}x · {int(t.get('views') or 0):,} views] {t.get('title')}"
        )
        lines.append(
            f"   Channel: {t.get('channel')} | Hook Formula: {t.get('formula')} | Audio: {t.get('audio_cue')}"
        )
        if t.get("url"):
            lines.append(f"   Link: {t['url']}")
        lines.append("")
    lines.append("Open Trend Radar in YT Shorts -> click 'Adapt to Episode' to spin up a script in your voice.")

    res = email_service.send_notification(
        subject=f"YT Shorts Viral Alert: {len(top)} Breakout Trend(s) Detected ({top[0].get('multiple')}x+)",
        message="\n".join(lines),
    )
    if res.get("status") == "success":
        alerted_ids = {t["id"] for t in top}
        for item in store.get("items", []):
            if item.get("id") in alerted_ids:
                item["alerted"] = True
    return res


def run_trend_scan(force_popular: bool = True) -> Dict[str, Any]:
    """Run a trend scan excluding previously shown videos so each scan brings fresh results."""
    cfg = get_watchlist_config()
    store = get_trends_store()

    seen_list: List[str] = list(store.get("seen_ids") or [])
    seen_set = set(seen_list)

    # Keep user-saved manual/adapted cards, and mark prior auto-scanned cards as seen so they don't repeat
    preserved_items: List[Dict[str, Any]] = []
    for old in store.get("items", []):
        vkey = _canonical_video_key(old)
        tid = old.get("id")
        for key in (vkey, tid):
            if key and key not in seen_set:
                seen_set.add(key)
                seen_list.append(key)
        is_manual = old.get("source") in ("manual_link", "manual_idea")
        if is_manual or old.get("adapted_episode_id"):
            preserved_items.append(old)

    all_notes: List[str] = []
    raw_candidates: List[Dict[str, Any]] = []

    if force_popular:
        pop_items, pop_notes = _fetch_youtube_most_popular(region=cfg.get("region", "IN"))
        raw_candidates.extend(pop_items)
        all_notes.extend(pop_notes)

    wl_items, wl_notes = _scan_watchlist_and_queries(cfg)
    raw_candidates.extend(wl_items)
    all_notes.extend(wl_notes)

    # Filter out any video already seen in past scans (or duplicated in the same batch)
    unseen_items: List[Dict[str, Any]] = []
    batch_seen = set(seen_set)
    skipped_repeats = 0
    for item in raw_candidates:
        tid = item.get("id") or ""
        vkey = _canonical_video_key(item)
        if tid in batch_seen or vkey in batch_seen:
            skipped_repeats += 1
            continue
        batch_seen.add(tid)
        batch_seen.add(vkey)
        unseen_items.append(item)

    unseen_items.sort(key=lambda x: (
        0 if _is_short_item(x) else 1,
        -int(x.get("views") or 0),
        -float(x.get("multiple") or 0),
    ))

    # Only persist newly discovered unseen items up to max pool (and record them as seen for future scans)
    new_scan_batch = unseen_items[:120]
    for item in new_scan_batch:
        for key in (_canonical_video_key(item), item.get("id")):
            if key and key not in seen_set:
                seen_set.add(key)
                seen_list.append(key)

    preserved_ids = {p.get("id") for p in preserved_items if p.get("id")}
    merged = new_scan_batch + [p for p in preserved_items if p.get("id") not in {x.get("id") for x in new_scan_batch}]
    if not new_scan_batch and skipped_repeats:
        all_notes.append(f"Skipped {skipped_repeats} already-shown video(s); click 'Reset Seen' to show them again.")
    elif skipped_repeats:
        all_notes.append(f"Filtered out {skipped_repeats} previously shown video(s).")

    store["items"] = merged[:120]
    store["seen_ids"] = seen_list[-2500:]
    store["last_scan_at"] = _now_iso()
    store["last_scan_note"] = " | ".join(all_notes) if all_notes else "Scan finished"

    email_res = _dispatch_breakout_email_if_needed(store, cfg)
    save_trends_store(store)

    return {
        "status": "success",
        "added_count": len(new_scan_batch),
        "skipped_repeats": skipped_repeats,
        "total_items": len(store["items"]),
        "last_scan_at": store["last_scan_at"],
        "notes": all_notes,
        "email_alert": email_res,
        "items": store["items"],
    }


def analyze_manual_trend(
    url: str = "",
    title: str = "",
    audio_cue: str = "",
    twist_idea: str = "",
    channel: str = "",
    fetch_metadata: bool = True,
) -> Dict[str, Any]:
    """
    Analyze a pasted YouTube/Instagram/TikTok trend link or manual viral concept.
    Enriches public link metadata via yt-dlp when possible, classifies its hook pattern,
    and saves it cleanly into data/trends.json.
    """
    clean_url = (url or "").strip()
    clean_title = (title or "").strip()
    clean_audio = (audio_cue or "").strip()
    clean_twist = (twist_idea or "").strip()
    clean_channel = (channel or "").strip()
    views = 0
    duration_sec = 0
    thumb = None
    meta_note = ""

    if clean_url and fetch_metadata:
        if not clean_url.lower().startswith(("http://", "https://")):
            meta_note = "Link is not http/https — saved using your manual description."
        else:
            yt_dlp = _find_yt_dlp_cmd()
            if yt_dlp:
                try:
                    proc = subprocess.run(
                        [*yt_dlp, *_yt_dlp_common_args(), "--dump-single-json", "--no-download", "--no-playlist", "--", clean_url],
                        capture_output=True,
                        text=True,
                        timeout=18,
                    )
                    if proc.returncode == 0 and proc.stdout.strip().startswith("{"):
                        meta = json.loads(proc.stdout)
                        clean_title = clean_title or meta.get("title") or "Untitled Viral Clip"
                        clean_channel = clean_channel or meta.get("channel") or meta.get("uploader") or "Manual Reference"
                        views = int(meta.get("view_count") or 0)
                        duration_sec = int(meta.get("duration") or 0)
                        thumb = meta.get("thumbnail")
                        track = meta.get("track") or ""
                        artist = meta.get("artist") or ""
                        if not clean_audio:
                            clean_audio = _detect_audio_cue(clean_title, track, artist, meta.get("description", ""))
                        meta_note = "Extracted public link metadata via yt-dlp."
                    else:
                        meta_note = "Platform restricted public metadata — saved using your manual description."
                except Exception as e:
                    meta_note = f"Link inspect fallback ({str(e)[:80]}) — saved using your manual description."
            else:
                meta_note = "Saved using your manual trend notes (install yt-dlp for auto link metadata)."

    if not clean_title:
        if clean_audio:
            clean_title = f"Viral Audio Format: {clean_audio}"
        elif clean_twist:
            clean_title = clean_twist[:70]
        elif clean_url:
            clean_title = f"Trend Reference ({clean_url[:48]})"
        else:
            raise ValueError("Enter a Trend Title, URL, or Audio/Song reference to analyze.")

    formula, shape = classify_hook_formula(clean_title)
    final_audio = clean_audio or _detect_audio_cue(clean_title)
    tid = _trend_id_from_key(f"manual:{clean_url or clean_title}:{final_audio}")

    item = {
        "id": tid,
        "source": "manual_link" if clean_url else "manual_idea",
        "channel": clean_channel or ("Instagram / External" if "instagram" in clean_url.lower() else "Creator Swipe File"),
        "title": clean_title,
        "url": clean_url,
        "views": views,
        "channel_median": views,
        "multiple": 3.0,
        "duration_sec": duration_sec,
        "formula": formula,
        "why_it_worked": clean_twist or shape or "Saved manual viral format for 90% core replication + personal twist.",
        "audio_cue": final_audio,
        "remix_format": "90% Viral Format + 10% Signature Twist",
        "notes": clean_twist,
        "thumbnail": thumb,
        "discovered_at": _now_iso(),
        "alerted": True,
    }

    store = get_trends_store()
    items = [x for x in store.get("items", []) if x.get("id") != tid]
    items.insert(0, item)
    store["items"] = items[:120]
    save_trends_store(store)

    return {
        "status": "success",
        "item": item,
        "meta_note": meta_note,
    }


def delete_trend_item(trend_id: str) -> bool:
    store = get_trends_store()
    before = len(store.get("items", []))
    target = next((x for x in store.get("items", []) if x.get("id") == trend_id), None)
    store["items"] = [x for x in store.get("items", []) if x.get("id") != trend_id]
    if target:
        seen = list(store.get("seen_ids") or [])
        for key in (_canonical_video_key(target), target.get("id")):
            if key and key not in seen:
                seen.append(key)
        store["seen_ids"] = seen[-2500:]
    if len(store["items"]) < before:
        save_trends_store(store)
        return True
    return False


def build_trend_adaptation_prompt(trend: Dict[str, Any], creator_twist: str = "", target_duration: str = "45s") -> str:
    """Build the Gemini prompt combining trend pattern + voice.md + dynamic duration scene count."""
    voice_rules = _read_voice_summary()
    dur_str = (target_duration or "45s").strip()
    plan = script_service.plan_scenes_for_duration(dur_str)
    skeleton = script_service.build_dynamic_scene_skeleton(plan["scene_count"])
    twist = (creator_twist or trend.get("notes") or "").strip() or "Keep 90% of the viral rhythm, visual surprise, and audio vibe, while grounding the payoff in our authentic storytelling style."

    return f"""Write a {dur_str} ({plan['format_label']}) script with {plan['scene_count']} scenes adapted from this breakout trend.

[SOURCE TREND INTEL]
- Reference Title: {trend.get('title', '')}
- Source / Creator: {trend.get('channel', '')} ({int(trend.get('views') or 0):,} views, {trend.get('multiple', 1.0)}x breakout)
- Hook Formula Pattern: {trend.get('formula', '')}
- Audio / Song / Sound Vibe: {trend.get('audio_cue', '')}
- Why It Worked: {trend.get('why_it_worked', '')}
- Creator's Creative Twist / Direction: {twist}
- Target Duration & Pacing: {dur_str} (~{plan['seconds']}s total -> write {plan['scene_count']} scenes, ~{plan['avg_sec_per_scene']}s / ~{plan['avg_words_per_scene']} words per scene)

[CHANNEL VOICE & TONE RULES (.agents/youtube/voice.md)]
{voice_rules}

[QUALITY RULES — CRITICAL]
1. NEVER output generic eye-level placeholders. Every [ON SCREEN: ...] tag MUST pair a fresh, unexpected visual concept/metaphor with a rotating camera angle per scene (16mm fisheye POV in Hook -> 90° overhead bird's-eye -> over-the-shoulder shadow -> 14mm worm's-eye hero low angle -> extreme macro detail -> stark silhouette payoff) and bold dual-tone lighting tailored to the creative twist above.
2. Generate ALL {plan['scene_count']} scenes cleanly (Hook + Scene 1 through Scene {plan['scene_count'] - 1}) so the full script naturally fills {dur_str}.
3. Write the ## Hook spoken Voice line to score 72+: use "you" or "your" inside the first 6 words, anchor with a specific detail or number, state stakes or contrast, keep it 9–20 words, and leave the outcome open.
4. Follow the channel voice rules strictly — zero hype cliches or subscribe pitches.
5. ALWAYS include a strong `Tags:` line with 15–20 high-reach YouTube SEO tags (comma-separated: mix broad viral discovery tags, topic keywords, audio/trend keywords, and curiosity search queries) so this video reaches maximum relevant audience.

[OUTPUT FORMAT — RETURN ONLY MARKDOWN MATCHING THIS {plan['scene_count']}-SCENE STRUCTURE]
# <Catchy Video Title>
Topic: <One-sentence core premise>
Angle: <Emotional hook / what makes this version click>
Target Duration: {dur_str}
Audio Track: {trend.get('audio_cue', 'Original Narration')}
Tags: <15-20 comma-separated high-reach YouTube SEO tags>

{skeleton}
"""


def _build_skill_template_script(trend: Dict[str, Any], creator_twist: str = "") -> Dict[str, Any]:
    """Deterministic smart adaptation fallback when GEMINI_API_KEY isn't set."""
    raw_title = str(trend.get("title") or "Viral Remix Short").strip()
    twist = (creator_twist or trend.get("notes") or "").strip()
    audio = str(trend.get("audio_cue") or "Trending Rhythm Track").strip()
    formula = str(trend.get("formula") or "The Reveal").strip()

    short_title = f"{raw_title[:42].strip()} — Remix" if not twist else twist[:52].strip()
    topic = f"Adapting '{raw_title}' with {audio} ({formula})"
    angle = twist or f"Uses the proven {formula} pacing of the original trend while upgrading visual storytelling and audio timing."

    hook_voice = (
        f"You keep hearing this {audio} everywhere—wait until you see what happens when we rebuild the twist ourselves."
        if "song" in audio.lower() or "remix" in audio.lower()
        else f"Why did {int(trend.get('views') or 0):,} people watch this twice? Look closely at the first two seconds."
        if int(trend.get("views") or 0) > 5000
        else "Watch what happens in the first three seconds—nobody expects the second frame."
    )

    base_tags = [
        "shorts", "youtube shorts", "viral", "trending", "storytelling",
        re.sub(r"[^a-zA-Z0-9 ]+", " ", raw_title).strip()[:35],
        re.sub(r"[^a-zA-Z0-9 ]+", " ", audio).strip()[:35],
        re.sub(r"[^a-zA-Z0-9 ]+", " ", formula).strip()[:30],
        "viral video", "must watch", "trending now", "fyp", "reels",
        "story time", "plot twist", "facts",
    ]
    tags_clean = ", ".join([t for t in dict.fromkeys([x.strip() for x in base_tags if x.strip()])])

    script_md = f"""# {short_title}
Topic: {topic}
Angle: {angle}
Target Duration: 40s
Audio Track: {audio}
Tags: {tags_clean}

## Hook
[ON SCREEN: Instant 9:16 cold open matching the exact silhouette/energy of '{raw_title[:45]}', crisp vertical motion inside 1.5s.]
Voice: "{hook_voice}"
Delivery: [Intriguing, conversational, 0.4s pause right before the visual snap]

## Scene 1 — The Familiar Rhythm
[ON SCREEN: Mirror the recognizable trend setup using high-contrast moody lighting while '{audio}' swells underneath at 25% mix.]
Voice: "Everyone knows how this setup usually goes—and you already think you know the punchline."
Delivery: [Measured storytelling rhythm, slight lean-in anticipation]

## Scene 2 — The Personal Twist
[ON SCREEN: Rapid beat-synced cut revealing the unexpected remix angle ({twist or 'authentic craft reveal'}) right on the music drop.]
Voice: "Instead of copying it frame for frame, we flipped the moment right when the beat drops."
Delivery: [Crisp emphasis on the beat drop, 0.5s pause to let the visual breathe]

## Scene 3 — The Payoff & Loop
[ON SCREEN: Clean hero frame resolving the visual back into the opening framing for an effortless loop with '{audio}'.]
Voice: "One familiar sound, one unexpected detail—and suddenly the whole frame hits differently."
Delivery: [Warm, resonant landing, let the final beat ring out cleanly]
"""
    return {
        "title": short_title,
        "topic": topic,
        "angle": angle,
        "target_duration": "40s",
        "audio_cue": audio,
        "tags": [t.strip() for t in tags_clean.split(",") if t.strip()],
        "script_markdown": script_md,
        "engine": "skill-template",
    }


def _parse_draft_from_markdown(
    markdown_text: str,
    trend: Dict[str, Any],
    creator_twist: str,
    engine: str,
) -> Dict[str, Any]:
    title_m = re.search(r"^#\s+(.+)$", markdown_text, re.M)
    topic_m = re.search(r"^Topic:\s*(.+)$", markdown_text, re.M | re.I)
    angle_m = re.search(r"^Angle:\s*(.+)$", markdown_text, re.M | re.I)
    dur_m = re.search(r"^Target Duration:\s*(.+)$", markdown_text, re.M | re.I)
    audio_m = re.search(r"^Audio Track:\s*(.+)$", markdown_text, re.M | re.I)
    tags_list = script_service.extract_tags_from_markdown(markdown_text)
    return {
        "title": title_m.group(1).strip() if title_m else f"{trend.get('title', 'Trend')[:42]} Remix",
        "topic": topic_m.group(1).strip() if topic_m else trend.get("title", ""),
        "angle": angle_m.group(1).strip() if angle_m else (creator_twist or trend.get("why_it_worked", "")),
        "target_duration": dur_m.group(1).strip() if dur_m else "45s",
        "audio_cue": audio_m.group(1).strip() if audio_m else trend.get("audio_cue", ""),
        "tags": tags_list,
        "script_markdown": markdown_text.rstrip() + "\n",
        "engine": engine,
    }


def adapt_trend_to_script(
    trend_id: str,
    creator_twist: str = "",
    use_gemini: bool = True,
    target_duration: str = "45s",
) -> Dict[str, Any]:
    """Generate an adapted script from a trend via Gemini API (if keyed) or smart template."""
    store = get_trends_store()
    trend = next((x for x in store.get("items", []) if x.get("id") == trend_id), None)
    if not trend:
        raise ValueError(f"Trend {trend_id} not found")

    if creator_twist.strip():
        trend["notes"] = creator_twist.strip()
        save_trends_store(store)

    dur_str = (target_duration or "45s").strip()
    master_prompt = build_trend_adaptation_prompt(trend, creator_twist, target_duration=dur_str)

    email_service._load_env_vars()
    raw_gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    gemini_key = raw_gemini_key if is_real_api_key(raw_gemini_key) else ""
    draft: Optional[Dict[str, Any]] = None
    ai_note = ""

    if use_gemini and gemini_key:
        cand_text, used_model, err_summary = script_service.call_gemini_text(gemini_key, master_prompt)
        if (
            cand_text
            and re.search(r"^#{1,3}\s+.*(?:hook|scene)", cand_text, re.I | re.M)
            and re.search(r"(?:Voice|Dialogue|Spoken):", cand_text, re.I)
        ):
            draft = _parse_draft_from_markdown(cand_text, trend, creator_twist, f"gemini ({used_model})")
            ai_note = f"Generated live with {used_model}."
        elif err_summary:
            ai_note = f"Gemini fallback ({err_summary[:140]}) — template ready."

    if not draft:
        draft = _build_skill_template_script(trend, creator_twist)
        if not gemini_key:
            ai_note = "Created structured adaptation template (set GEMINI_API_KEY in .env for live LLM rewriting, or copy the Gemini Pro prompt)."
        elif not ai_note:
            ai_note = "Created structured adaptation template (Gemini response did not match scene format)."

    return {
        "status": "success",
        "trend": trend,
        "draft": draft,
        "gemini_prompt": master_prompt,
        "ai_note": ai_note,
    }


def create_episode_from_trend(
    trend_id: str,
    creator_twist: str = "",
    auto_extract: bool = True,
    script_override: Optional[str] = None,
    target_duration: str = "45s",
) -> Dict[str, Any]:
    """Create a real episode + script.md + prompts from an analyzed trend."""
    clean_override = (script_override or "").strip()
    dur_str = (target_duration or "45s").strip()
    if clean_override:
        store = get_trends_store()
        trend = next((x for x in store.get("items", []) if x.get("id") == trend_id), None)
        if not trend:
            raise ValueError(f"Trend {trend_id} not found")
        draft = _parse_draft_from_markdown(clean_override, trend, creator_twist, "user-reviewed")
        adapted = {
            "trend": trend,
            "draft": draft,
            "ai_note": "Used reviewed script preview.",
            "gemini_prompt": build_trend_adaptation_prompt(trend, creator_twist, target_duration=dur_str),
        }
    else:
        adapted = adapt_trend_to_script(trend_id, creator_twist=creator_twist, use_gemini=True, target_duration=dur_str)
        draft = adapted["draft"]
        trend = adapted["trend"]

    with DATA_LOCK:
        episodes = read_json(EPISODES_FILE, [])
        if not isinstance(episodes, list):
            episodes = []

        new_num = episode_service.allocate_next_episode_number()
        ep_id = f"ep_{new_num}"
        title = draft["title"]
        slug = re.sub(r"[^a-zA-Z0-9]+", "-", title.lower()).strip("-")[:48] or f"ep-{new_num}"

        ep_path = EPISODES_DIR / f"{ep_id}_{slug}"
        (ep_path / "media").mkdir(parents=True, exist_ok=True)
        (ep_path / "music").mkdir(parents=True, exist_ok=True)

        new_ep: Dict[str, Any] = {
            "id": ep_id,
            "episode_number": new_num,
            "title": title,
            "slug": slug,
            "topic": draft["topic"],
            "angle": draft["angle"],
            "target_duration": draft.get("target_duration") or "45s",
            "stage": "Scripted",
            "status": "draft",
            "progress": 0,
            "total_prompts": 0,
            "fulfilled_prompts": 0,
            "scheduled_date": None,
            "score": None,
            "script_status": "Adapted from Trend",
            "output_file": None,
            "blocker_note": None,
            "youtube_url": None,
            "source_trend_id": trend_id,
            "audio_cue": draft.get("audio_cue") or trend.get("audio_cue"),
            "tags": draft.get("tags") or [],
            "music_file": None,
            "music_volume": 0.22,
        }

        (ep_path / "script.md").write_text(draft["script_markdown"], encoding="utf-8")
        write_json_atomic(ep_path / "meta.json", new_ep)

        episodes.append(new_ep)
        write_json_atomic(EPISODES_FILE, episodes)

    # Auto-score spoken hook via hookscore.py
    hook_match = re.search(r"#{1,3}\s*.*hook[\s\S]*?(?:Voice|Dialogue|Spoken):\s*\"?([^\n\"]+)", draft["script_markdown"], re.I)
    if hook_match:
        script_service.run_hookscore(hook_match.group(1).strip(), episode_id=ep_id)

    extract_res = None
    extract_error = None
    if auto_extract:
        try:
            extract_res = prompt_extractor.extract_and_save_prompts(ep_id, draft["script_markdown"])
        except Exception as exc:
            extract_error = str(exc)
            logger.warning("Prompt extraction failed for trend episode %s: %s", ep_id, exc)

    # Record back-link on the trend item
    with DATA_LOCK:
        store = get_trends_store()
        for t in store.get("items", []):
            if t.get("id") == trend_id:
                t["adapted_episode_id"] = ep_id
                break
        save_trends_store(store)

        refreshed = read_json(EPISODES_FILE, [])
        if isinstance(refreshed, list):
            new_ep = next((e for e in refreshed if e.get("id") == ep_id), new_ep)

    return {
        "status": "success",
        "episode": new_ep,
        "engine": draft.get("engine"),
        "ai_note": adapted.get("ai_note"),
        "gemini_prompt": adapted.get("gemini_prompt"),
        "prompts_count": (extract_res or {}).get("prompts_count", 0),
        "extract_error": extract_error,
    }


def _clean_yt_dlp_error_text(raw: str) -> str:
    """Strip yt-dlp FAQ URLs and verbose prefixes into a short mobile-friendly reason."""
    msg = re.sub(r"^ERROR:\s*(?:\[[^\]]+\]\s*[A-Za-z0-9_-]{6,}:\s*)?", "", (raw or "").strip())
    msg = re.sub(
        r"\bUse\s+--cookies-from-browser\b.*?(?=$|\n)",
        "",
        msg,
        flags=re.I,
    )
    msg = re.sub(r"See\s+https?://\S+.*?(?=$|\n)", "", msg, flags=re.I)
    msg = re.sub(r"https?://github\.com/yt-dlp/\S+", "", msg, flags=re.I)
    msg = re.sub(r"\bAlso\s*\)?\s*$", "", msg, flags=re.I)
    msg = re.sub(r"\s+", " ", msg).strip(" .:-)")
    if not msg:
        return "Source blocked automated download"
    if len(msg) > 150:
        return msg[:147].rstrip() + "..."
    return msg


def _extract_yt_dlp_error(proc: subprocess.CompletedProcess) -> str:
    """Extract the real ERROR line from yt-dlp stderr/stdout instead of trailing progress text."""
    stderr_lines = [ln.strip() for ln in (proc.stderr or "").splitlines() if ln.strip()]
    stdout_lines = [ln.strip() for ln in (proc.stdout or "").splitlines() if ln.strip()]
    all_lines = stderr_lines + stdout_lines

    error_lines = [ln for ln in all_lines if re.search(r"\bERROR:\s*", ln)]
    if error_lines:
        return _clean_yt_dlp_error_text(error_lines[-1])

    warn_lines = [ln for ln in stderr_lines if not ln.startswith("[") and "ffmpeg not found" not in ln.lower()]
    if warn_lines:
        return _clean_yt_dlp_error_text(warn_lines[-1])
    if stderr_lines:
        return _clean_yt_dlp_error_text(stderr_lines[-1])
    if stdout_lines:
        return _clean_yt_dlp_error_text(stdout_lines[-1])
    return "Source blocked automated download"


def _persist_refreshed_cookies(temp_cookies: Optional[Path]) -> None:
    """Persist rotated session cookies written by yt-dlp back to COOKIES_FILE."""
    if not temp_cookies or not temp_cookies.exists():
        return
    try:
        if temp_cookies.resolve() == COOKIES_FILE.resolve():
            return
    except OSError:
        pass
    try:
        raw = temp_cookies.read_text(encoding="utf-8", errors="ignore")
        entries = [ln for ln in raw.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
        if len(entries) < 3:
            return
        COOKIES_FILE.parent.mkdir(parents=True, exist_ok=True)
        COOKIES_FILE.write_text(raw, encoding="utf-8")
    except OSError:
        pass


def _download_direct_media_url(url: str) -> Tuple[Optional[str], Optional[bytes], Optional[str]]:
    """Fetch direct MP4/MOV/WebM/MKV URLs over HTTP without requiring yt-dlp or YouTube cookies."""
    from urllib.parse import urlparse

    clean_url = (url or "").strip()
    parsed = urlparse(clean_url)
    host = (parsed.netloc or "").lower()
    path_lower = (parsed.path or "").lower()
    ext_match = re.search(r"\.(mp4|mov|webm|mkv|m4v)$", path_lower)
    is_social_page = any(
        dom in host
        for dom in ("youtube.com", "youtu.be", "instagram.com", "tiktok.com", "facebook.com", "x.com", "twitter.com")
    )
    if is_social_page and not ext_match:
        return None, None, None

    max_bytes = 140 * 1024 * 1024
    try:
        with requests.get(
            clean_url,
            stream=True,
            allow_redirects=True,
            timeout=(10, 45),
            headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"},
        ) as resp:
            if resp.status_code >= 400:
                if ext_match:
                    return None, None, f"Direct video URL returned HTTP {resp.status_code}."
                return None, None, None

            content_type = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            is_video_ct = content_type.startswith("video/")
            is_binary_ct = content_type in ("application/octet-stream", "binary/octet-stream")
            if not (is_video_ct or (ext_match and (is_binary_ct or not content_type.startswith(("text/", "application/json"))))):
                return None, None, None

            cl_hdr = resp.headers.get("Content-Length")
            if cl_hdr and cl_hdr.isdigit() and int(cl_hdr) > max_bytes:
                return None, None, "Direct video URL exceeds the 140 MB size limit."

            chunks: List[bytes] = []
            total = 0
            for chunk in resp.iter_content(chunk_size=65536):
                if not chunk:
                    continue
                total += len(chunk)
                if total > max_bytes:
                    return None, None, "Direct video URL exceeds the 140 MB size limit."
                chunks.append(chunk)

            payload = b"".join(chunks)
            if len(payload) <= 4096:
                return None, None, "Direct video URL returned an empty or invalid clip."

            ext = ext_match.group(1) if ext_match else (
                "webm" if "webm" in content_type else ("mov" if "quicktime" in content_type else "mp4")
            )
            return f"direct_clip.{ext}", payload, None
    except requests.RequestException as exc:
        if ext_match:
            return None, None, f"Could not reach direct video URL ({str(exc)[:110]})."
        return None, None, None


def _is_youtube_bot_or_auth_error(err_msg: str) -> bool:
    low = (err_msg or "").lower()
    return any(tok in low for tok in (
        "not a bot",
        "sign in to confirm",
        "use --cookies",
        "http error 403",
        "403: forbidden",
        "login required",
        "cookies",
    ))


def _download_trend_clip_bytes(url: str) -> Tuple[Optional[str], Optional[bytes], Optional[str]]:
    """Download the exact video file for a trending URL using direct HTTP video or yt-dlp fallbacks."""
    clean_url = (url or "").strip()
    if not clean_url or not re.match(r"^https?://", clean_url, re.I):
        return None, None, "Trend item has no valid downloadable video URL — upload your saved clip manually in the editor."

    direct_name, direct_bytes, direct_err = _download_direct_media_url(clean_url)
    if direct_name and direct_bytes:
        return direct_name, direct_bytes, None
    if direct_err:
        return None, None, f"{direct_err} Upload the clip manually in the editor."

    yt_cmd = _find_yt_dlp_cmd()
    if not yt_cmd:
        return None, None, "yt-dlp is not installed on this server — upload your saved clip manually in the editor."

    ffmpeg_exe = assembly_service._find_ffmpeg_exe()
    low_mem = assembly_service._is_low_mem_env()
    is_youtube = bool(re.search(r"(?:youtube\.com|youtu\.be)", clean_url, re.I))
    has_cookies = bool(_get_youtube_cookies_path())

    primary_fmt = (
        "bestvideo[height<=720][vcodec^=avc1]+bestaudio[ext=m4a]/"
        "bestvideo[height<=720]+bestaudio[acodec!=none]/"
        "best[acodec!=none][vcodec!=none][height<=720]/"
        "best[acodec!=none][vcodec!=none]/best"
        if low_mem
        else "bestvideo[height<=1080][vcodec^=avc1]+bestaudio[ext=m4a]/"
        "bestvideo[height<=1080]+bestaudio[acodec!=none]/"
        "best[acodec!=none][vcodec!=none][height<=1080]/"
        "best[acodec!=none][vcodec!=none]/best"
    )
    muxed_fmt = "18/best[acodec!=none][vcodec!=none][ext=mp4]/best[acodec!=none][vcodec!=none]/best"

    strategies: List[Tuple[str, str, List[str], bool]] = [
        ("primary", primary_fmt, [], has_cookies),
    ]
    if is_youtube:
        if has_cookies:
            strategies.extend([
                ("yt_mweb_web", primary_fmt, ["--extractor-args", "youtube:player_client=mweb,web"], True),
                ("yt_tv_downgraded", primary_fmt, ["--extractor-args", "youtube:player_client=tv_downgraded,web_embedded"], True),
                ("yt_android_vr", muxed_fmt, ["--extractor-args", "youtube:player_client=android_vr,ios"], False),
            ])
        else:
            strategies.extend([
                ("yt_android_vr", muxed_fmt, ["--extractor-args", "youtube:player_client=android_vr,ios"], False),
                ("yt_mweb_web", muxed_fmt, ["--extractor-args", "youtube:player_client=mweb,web"], False),
                ("yt_tv_downgraded", muxed_fmt, ["--extractor-args", "youtube:player_client=tv_downgraded"], False),
            ])
    else:
        strategies.append(("fallback_muxed", muxed_fmt, [], has_cookies))

    last_err = ""
    cookie_attempt_err = ""
    saw_bot_block = False
    video_only_fallback: Optional[Tuple[str, bytes]] = None

    with tempfile.TemporaryDirectory(prefix="yt_trend_dl_") as tmp_dir:
        dl_dir = Path(tmp_dir)
        temp_cookies: Optional[Path] = None
        src_cookies = _get_youtube_cookies_path()
        if src_cookies and src_cookies.exists():
            try:
                temp_cookies = dl_dir / "cookies.txt"
                shutil.copyfile(src_cookies, temp_cookies)
            except OSError:
                temp_cookies = src_cookies

        for label, fmt, extra_args, use_cookies in strategies:
            sub_dir = dl_dir / label
            sub_dir.mkdir(parents=True, exist_ok=True)
            base_args = _yt_dlp_common_args(include_cookies=False)
            if use_cookies and temp_cookies and temp_cookies.exists():
                base_args += ["--cookies", str(temp_cookies)]
            cmd = yt_cmd + [
                *base_args,
                *extra_args,
                "--no-cache-dir",
                "--no-playlist",
                "--no-warnings",
                "--retries", "2",
                "--fragment-retries", "2",
                "--socket-timeout", "20",
                "--max-filesize", "140M",
                "-f", fmt,
                "--merge-output-format", "mp4",
                "-o", str(sub_dir / "trend_clip.%(ext)s"),
            ]
            if ffmpeg_exe:
                cmd += ["--ffmpeg-location", ffmpeg_exe]
            cmd.append(clean_url)

            try:
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
            except subprocess.TimeoutExpired:
                last_err = f"Timed out after 90s while fetching video ({label})."
                if use_cookies:
                    cookie_attempt_err = last_err
                logger.warning("yt-dlp timed out during %s for %s", label, clean_url)
                continue
            except Exception as exc:
                last_err = str(exc)[:180]
                if use_cookies:
                    cookie_attempt_err = last_err
                continue

            cands = sorted(
                [
                    f for f in sub_dir.iterdir()
                    if f.is_file()
                    and f.suffix.lower() in assembly_service.VIDEO_EXTS
                    and not f.name.endswith(".part")
                    and f.stat().st_size > 4096
                ],
                key=lambda p: p.stat().st_size,
                reverse=True,
            )
            if not cands:
                err_msg = _extract_yt_dlp_error(proc)
                if _is_youtube_bot_or_auth_error(err_msg) and (use_cookies or not has_cookies):
                    saw_bot_block = True
                if use_cookies and not cookie_attempt_err:
                    cookie_attempt_err = err_msg
                last_err = err_msg
                logger.warning("yt-dlp %s failed for %s: %s", label, clean_url, err_msg)
                continue

            best_file = cands[0]
            if ffmpeg_exe:
                vw, vh, has_aud = assembly_service._probe_video_info_ffmpeg(ffmpeg_exe, best_file)
                if vw <= 0 or vh <= 0:
                    last_err = "Downloaded file had no valid video stream."
                    continue
                if not has_aud:
                    logger.warning("yt-dlp %s lacked audio stream for %s — checking fallback with audio.", label, clean_url)
                    if use_cookies:
                        _persist_refreshed_cookies(temp_cookies)
                    if video_only_fallback is None:
                        video_only_fallback = (best_file.name, best_file.read_bytes())
                    continue

            if use_cookies:
                _persist_refreshed_cookies(temp_cookies)
            return best_file.name, best_file.read_bytes(), None

    if video_only_fallback is not None:
        return video_only_fallback[0], video_only_fallback[1], None

    detail_err = cookie_attempt_err or last_err
    if saw_bot_block:
        if has_cookies:
            cookies_info = get_youtube_cookies_status()
            if not cookies_info.get("authenticated"):
                return (
                    None,
                    None,
                    "Cookies file is missing YouTube sign-in tokens (LOGIN_INFO/SID). Sign into YouTube in Incognito first, then re-export cookies.txt.",
                )
            return (
                None,
                None,
                "YouTube blocked Render's server IP (cookies expired or bot check). Refresh cookies in Settings, paste a Direct MP4 URL below, or upload the clip.",
            )
        return (
            None,
            None,
            "YouTube blocked Render's server IP (bot check). Add YouTube Cookies in Settings, paste a Direct MP4 URL below, or upload the clip.",
        )

    hint = detail_err or "Source blocked automated download."
    return None, None, f"Could not auto-fetch video ({hint}). Upload the clip manually in the editor."


def fetch_video_for_episode(episode_id: str, source_url: Optional[str] = None) -> Dict[str, Any]:
    """Download or retry auto-fetching a source video URL for an existing episode."""
    ep = episode_service.get_episode_by_id(episode_id)
    if not ep:
        raise ValueError(f"Episode {episode_id} not found.")

    target_url = (source_url or ep.get("source_video_url") or "").strip()
    if not target_url:
        raise ValueError("No source video URL provided for this episode.")

    if source_url and source_url.strip() != ep.get("source_video_url"):
        episode_service.update_episode(episode_id, {"source_video_url": target_url})

    dl_name, dl_bytes, dl_err = _download_trend_clip_bytes(target_url)
    if not dl_bytes or not dl_name:
        return {
            "status": "needs_upload",
            "downloaded": False,
            "download_error": dl_err or "Could not auto-fetch video.",
            "episode": episode_service.get_episode_by_id(episode_id),
        }

    render_res = assembly_service.replace_episode_source_video(
        episode_id, dl_name, dl_bytes, preserve_edits=True
    )
    return {
        "status": "ready",
        "downloaded": True,
        "download_error": None,
        "episode": episode_service.get_episode_by_id(episode_id),
        "render": render_res,
    }


def create_direct_edit_episode_from_trend(trend_id: str) -> Dict[str, Any]:
    """Create a direct-edit episode (no AI script/prompts) by fetching the exact trending video."""
    store = get_trends_store()
    trend = next((x for x in store.get("items", []) if x.get("id") == trend_id), None)
    if not trend:
        raise ValueError(f"Trend {trend_id} not found")

    raw_title = re.sub(r"\s+", " ", str(trend.get("title") or "Trending Direct Edit")).strip()
    title = (raw_title[:86] + "…") if len(raw_title) > 87 else raw_title
    url = str(trend.get("url") or "").strip()

    kw_tokens = []
    seen_kw = set()
    for w in re.findall(r"[A-Za-z0-9]{3,}", raw_title):
        wl = w.lower()
        if wl not in seen_kw and wl not in ("the", "and", "for", "with", "this", "that", "from", "you"):
            seen_kw.add(wl)
            kw_tokens.append(w)
    tags = ["Shorts", "Trending", "ViralShorts"] + kw_tokens[:8]

    with DATA_LOCK:
        episodes = read_json(EPISODES_FILE, [])
        if not isinstance(episodes, list):
            episodes = []

        new_num = episode_service.allocate_next_episode_number()
        ep_id = f"ep_{new_num}"
        slug = re.sub(r"[^a-zA-Z0-9]+", "-", title.lower()).strip("-")[:48] or f"ep-{new_num}"
        ep_path = EPISODES_DIR / f"{ep_id}_{slug}"
        (ep_path / "media").mkdir(parents=True, exist_ok=True)
        (ep_path / "music").mkdir(parents=True, exist_ok=True)

        dur_sec = int(trend.get("duration_sec") or 0)
        new_ep: Dict[str, Any] = {
            "id": ep_id,
            "episode_number": new_num,
            "title": title,
            "slug": slug,
            "topic": trend.get("why_it_worked") or "Direct trend edit with custom song, trim & channel logo",
            "angle": f"Direct Edit from {trend.get('channel') or 'Trending Source'} (No AI generation)",
            "target_duration": f"{dur_sec}s" if dur_sec > 0 else "30s",
            "stage": "Ready for Assembly",
            "status": "in-assembly",
            "progress": 100,
            "total_prompts": 0,
            "fulfilled_prompts": 0,
            "scheduled_date": None,
            "score": None,
            "script_status": "Direct Edit (No AI)",
            "output_file": None,
            "blocker_note": None,
            "youtube_url": None,
            "source_trend_id": trend_id,
            "source_video_url": url or None,
            "direct_edit": True,
            "audio_cue": trend.get("audio_cue"),
            "tags": tags,
            "music_file": None,
            "music_volume": 0.22,
        }
        write_json_atomic(ep_path / "meta.json", new_ep)
        episodes.append(new_ep)
        write_json_atomic(EPISODES_FILE, episodes)

        latest_store = get_trends_store()
        for t in latest_store.get("items", []):
            if t.get("id") == trend_id:
                t["direct_episode_id"] = ep_id
                break
        save_trends_store(latest_store)

    dl_name, dl_bytes, dl_err = _download_trend_clip_bytes(url)
    downloaded = False
    render_res = None
    if dl_bytes and dl_name:
        try:
            render_res = assembly_service.replace_episode_source_video(
                ep_id, dl_name, dl_bytes, preserve_edits=False
            )
            downloaded = True
        except Exception as exc:
            dl_err = f"Video normalization failed: {exc}"

    with DATA_LOCK:
        refreshed = read_json(EPISODES_FILE, [])
        if isinstance(refreshed, list):
            new_ep = next((e for e in refreshed if e.get("id") == ep_id), new_ep)

    return {
        "status": "ready" if downloaded else "needs_upload",
        "downloaded": downloaded,
        "download_error": dl_err,
        "episode": new_ep,
        "render": render_res,
    }
