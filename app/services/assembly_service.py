import importlib.util
import json
import math
import os
import random
import re
import shutil
import subprocess
import tempfile
import textwrap
import threading
import time
from pathlib import Path
from typing import Dict, Any, List, Optional, Tuple

from app.services.json_store import DATA_LOCK, read_json, write_json_atomic, sanitize_filename

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / "data"
EPISODES_DIR = BASE_DIR / "episodes"
EPISODES_FILE = DATA_DIR / "episodes.json"
PROMPTS_FILE = DATA_DIR / "prompts.json"

VIDEO_EXTS = {".mp4", ".mov", ".webm", ".mkv"}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp"}
AUDIO_EXTS = {".wav", ".mp3", ".m4a", ".aac", ".ogg"}

_RENDER_LOCKS_GUARD = threading.Lock()
_EPISODE_RENDER_LOCKS: Dict[str, threading.RLock] = {}

_ASSEMBLY_JOBS_LOCK = threading.Lock()
_ASSEMBLY_JOBS: Dict[str, Dict[str, Any]] = {}


def _set_assembly_progress(
    episode_id: str,
    *,
    status: Optional[str] = None,
    stage: Optional[str] = None,
    scene_index: Optional[int] = None,
    scenes_total: Optional[int] = None,
    pct: Optional[int] = None,
    result: Optional[Dict[str, Any]] = None,
) -> None:
    with _ASSEMBLY_JOBS_LOCK:
        job = _ASSEMBLY_JOBS.setdefault(
            episode_id,
            {
                "episode_id": episode_id,
                "status": "running",
                "stage": "Preparing scenes...",
                "scene_index": 0,
                "scenes_total": 0,
                "pct": 5,
                "started_at": time.time(),
                "finished_at": None,
                "result": None,
            },
        )
        if status is not None:
            job["status"] = status
        if stage is not None:
            job["stage"] = stage
        if scene_index is not None:
            job["scene_index"] = scene_index
        if scenes_total is not None:
            job["scenes_total"] = scenes_total
        if pct is not None:
            job["pct"] = max(0, min(100, int(pct)))
        if result is not None:
            job["result"] = result
        if status in ("ready", "error", "pending_media"):
            job["finished_at"] = time.time()


def get_assemble_status(episode_id: str) -> Dict[str, Any]:
    with _ASSEMBLY_JOBS_LOCK:
        job = _ASSEMBLY_JOBS.get(episode_id)
        if job:
            snap = dict(job)
            snap["elapsed_sec"] = round(
                max(0.0, (snap.get("finished_at") or time.time()) - float(snap.get("started_at") or time.time())),
                1,
            )
            return snap
    return {
        "episode_id": episode_id,
        "status": "idle",
        "stage": "",
        "scene_index": 0,
        "scenes_total": 0,
        "pct": 0,
        "elapsed_sec": 0.0,
        "result": None,
    }


def start_assemble_episode_background(episode_id: str) -> Dict[str, Any]:
    """Kick off episode video assembly asynchronously and return initial job status immediately."""
    with _ASSEMBLY_JOBS_LOCK:
        existing = _ASSEMBLY_JOBS.get(episode_id)
        if existing and existing.get("status") == "running":
            snap = dict(existing)
            snap["elapsed_sec"] = round(max(0.0, time.time() - float(snap.get("started_at") or time.time())), 1)
            return snap

        _ASSEMBLY_JOBS[episode_id] = {
            "episode_id": episode_id,
            "status": "running",
            "stage": "Inspecting scene files...",
            "scene_index": 0,
            "scenes_total": 0,
            "pct": 1,
            "started_at": time.time(),
            "finished_at": None,
            "result": None,
        }

    def _worker():
        try:
            res = assemble_episode_video(episode_id)
            final_status = res.get("status") if isinstance(res, dict) else "error"
            if final_status not in ("ready", "error", "pending_media"):
                final_status = "ready" if (res and res.get("output_file")) else "error"
            _set_assembly_progress(
                episode_id,
                status=final_status,
                stage=res.get("message") or ("Video ready!" if final_status == "ready" else "Render failed"),
                pct=100 if final_status == "ready" else 0,
                result=res,
            )
        except Exception as exc:
            _set_assembly_progress(
                episode_id,
                status="error",
                stage=f"Assembly failed: {exc}",
                pct=0,
                result={"status": "error", "message": f"Assembly failed: {exc}", "error_detail": str(exc)},
            )

    threading.Thread(target=_worker, name=f"assemble-{episode_id}", daemon=True).start()
    return get_assemble_status(episode_id)


def start_apply_video_edits_background(episode_id: str, raw_edits: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Run Studio video/audio edits asynchronously with live 1%-100% FFmpeg progress."""
    with _ASSEMBLY_JOBS_LOCK:
        existing = _ASSEMBLY_JOBS.get(episode_id)
        if existing and existing.get("status") == "running":
            snap = dict(existing)
            snap["elapsed_sec"] = round(max(0.0, time.time() - float(snap.get("started_at") or time.time())), 1)
            return snap

        _ASSEMBLY_JOBS[episode_id] = {
            "episode_id": episode_id,
            "status": "running",
            "stage": "Preparing video & audio edits...",
            "scene_index": 0,
            "scenes_total": 1,
            "pct": 1,
            "started_at": time.time(),
            "finished_at": None,
            "result": None,
        }

    def _worker():
        try:
            res = apply_episode_video_edits(episode_id, raw_edits, track_progress=True)
            final_status = res.get("status") if isinstance(res, dict) else "error"
            if final_status not in ("ready", "error", "pending_media"):
                final_status = "ready" if (res and res.get("output_file")) else "error"
            _set_assembly_progress(
                episode_id,
                status=final_status,
                stage=res.get("message") or ("Edits applied!" if final_status == "ready" else "Edit failed"),
                pct=100 if final_status == "ready" else 0,
                result=res,
            )
        except Exception as exc:
            _set_assembly_progress(
                episode_id,
                status="error",
                stage=f"Edit failed: {exc}",
                pct=0,
                result={"status": "error", "message": f"Edit render failed: {exc}", "error_detail": str(exc)},
            )

    threading.Thread(target=_worker, name=f"edit-{episode_id}", daemon=True).start()
    return get_assemble_status(episode_id)


def _get_episode_render_lock(episode_id: str) -> threading.RLock:
    with _RENDER_LOCKS_GUARD:
        lock = _EPISODE_RENDER_LOCKS.get(episode_id)
        if lock is None:
            lock = threading.RLock()
            _EPISODE_RENDER_LOCKS[episode_id] = lock
        return lock


def _is_low_mem_env() -> bool:
    """Detect memory-constrained cloud containers (e.g. Render 512 MB free tier)."""
    flag = os.environ.get("FFMPEG_LOW_MEM", "").strip().lower()
    if flag in ("1", "true", "yes", "on"):
        return True
    if flag in ("0", "false", "no", "off"):
        return False
    return os.environ.get("RENDER", "").strip().lower() in ("1", "true", "yes")


def _ffmpeg_encode_flags(default_preset: str = "veryfast") -> List[str]:
    if _is_low_mem_env():
        threads = os.environ.get("FFMPEG_THREADS", "1").strip() or "1"
        return [
            "-threads", threads,
            "-preset", "superfast",
            "-x264-params", "rc-lookahead=10:ref=1:bframes=0:sync-lookahead=0",
        ]
    return ["-preset", default_preset]


def _ffmpeg_quality_flags(default_crf: str = "18") -> List[str]:
    if _is_low_mem_env():
        return ["-crf", "21", "-profile:v", "main"]
    return ["-crf", default_crf, "-profile:v", "high"]


def _ffmpeg_timeout_sec() -> int:
    return 300 if _is_low_mem_env() else 180


def _run_ffmpeg_with_progress(
    cmd: List[str],
    *,
    expected_dur: float,
    start_pct: int,
    end_pct: int,
    episode_id: Optional[str],
    stage_label: str,
    timeout_sec: int,
) -> subprocess.CompletedProcess:
    """Run FFmpeg and stream real frame progress (`1%`–`99%`) via `-progress pipe:1` when tracking an episode."""
    if not episode_id or len(cmd) < 2:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_sec)

    full_cmd = [*cmd[:-1], "-progress", "pipe:1", "-nostats", cmd[-1]]
    proc = subprocess.Popen(
        full_cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    stderr_chunks: List[str] = []
    timed_out = threading.Event()

    def _drain_stderr() -> None:
        try:
            if proc.stderr is not None:
                stderr_chunks.append(proc.stderr.read())
        except Exception:
            pass

    def _on_timeout() -> None:
        timed_out.set()
        try:
            proc.kill()
        except OSError:
            pass

    err_thread = threading.Thread(target=_drain_stderr, daemon=True)
    err_thread.start()
    timer = threading.Timer(timeout_sec, _on_timeout)
    timer.start()

    last_pct = start_pct
    _set_assembly_progress(episode_id, pct=max(1, start_pct), stage=stage_label)
    try:
        if proc.stdout is not None:
            for raw_line in proc.stdout:
                line = raw_line.strip()
                if line.startswith(("out_time_us=", "out_time_ms=")):
                    raw_val = line.split("=", 1)[1].strip()
                    if raw_val.isdigit():
                        sec_done = int(raw_val) / 1_000_000.0
                        frac = max(0.0, min(0.99, sec_done / max(0.3, expected_dur)))
                        live_pct = int(round(start_pct + frac * max(0, end_pct - start_pct)))
                        live_pct = max(start_pct, min(end_pct, live_pct))
                        if live_pct > last_pct:
                            last_pct = live_pct
                            _set_assembly_progress(episode_id, pct=live_pct, stage=stage_label)
        proc.wait()
    finally:
        timer.cancel()
        err_thread.join(timeout=2)

    stderr_text = "".join(stderr_chunks)
    if timed_out.is_set():
        raise RuntimeError(f"FFmpeg timed out after {timeout_sec}s during: {stage_label}")
    return subprocess.CompletedProcess(full_cmd, proc.returncode or 0, "", stderr_text)


def _find_ffmpeg_exe() -> Optional[str]:
    """Locate ffmpeg executable from PATH, imageio_ffmpeg, or common Windows paths."""
    found = shutil.which("ffmpeg")
    if found:
        return found

    if importlib.util.find_spec("imageio_ffmpeg") is not None:
        try:
            import imageio_ffmpeg
            exe = imageio_ffmpeg.get_ffmpeg_exe()
            if exe and Path(exe).exists():
                return exe
        except Exception:
            pass

    for candidate in [
        r"C:\ffmpeg\bin\ffmpeg.exe",
        r"C:\Program Files\ffmpeg\bin\ffmpeg.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Links\ffmpeg.exe"),
    ]:
        if candidate and Path(candidate).exists():
            return candidate
    return None


def _probe_duration_ffmpeg(ffmpeg_exe: str, media_path: Path, default_sec: float = 4.0) -> float:
    """Measure media duration cleanly via ffprobe or ffmpeg stderr fallback."""
    ffprobe_exe = str(Path(ffmpeg_exe).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe"))
    if Path(ffprobe_exe).exists() or shutil.which("ffprobe"):
        probe_cmd = ffprobe_exe if Path(ffprobe_exe).exists() else "ffprobe"
        try:
            out = subprocess.check_output(
                [
                    probe_cmd, "-v", "error", "-show_entries", "format=duration",
                    "-of", "default=noprint_wrappers=1:nokey=1", str(media_path)
                ],
                text=True,
                stderr=subprocess.STDOUT,
                timeout=15,
            ).strip()
            val = float(out)
            if val > 0:
                return val
        except Exception:
            pass

    try:
        proc = subprocess.run(
            [ffmpeg_exe, "-i", str(media_path)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr or "")
        if m:
            hrs, mins, secs = int(m.group(1)), int(m.group(2)), float(m.group(3))
            total = hrs * 3600 + mins * 60 + secs
            if total > 0:
                return total
    except Exception:
        pass
    return default_sec


def _load_moviepy():
    """Load MoviePy supporting both v2.x (moviepy) and v1.x (moviepy.editor)."""
    try:
        from moviepy import VideoFileClip, ImageClip, AudioFileClip, concatenate_videoclips
        return {
            "v2": True,
            "VideoFileClip": VideoFileClip,
            "ImageClip": ImageClip,
            "AudioFileClip": AudioFileClip,
            "concatenate_videoclips": concatenate_videoclips,
        }
    except ImportError:
        import moviepy.editor as mpy
        return {
            "v2": False,
            "VideoFileClip": mpy.VideoFileClip,
            "ImageClip": mpy.ImageClip,
            "AudioFileClip": mpy.AudioFileClip,
            "concatenate_videoclips": mpy.concatenate_videoclips,
        }


def _set_duration(clip, duration: float, is_v2: bool):
    return clip.with_duration(duration) if is_v2 else clip.set_duration(duration)


def _set_audio(clip, audio, is_v2: bool):
    return clip.with_audio(audio) if is_v2 else clip.set_audio(audio)


def _without_audio(clip, is_v2: bool):
    return clip.without_audio() if hasattr(clip, "without_audio") else clip


def _subclip(clip, start: float, end: float, is_v2: bool):
    return clip.subclipped(start, end) if is_v2 else clip.subclip(start, end)


def _resize_to_size(clip, width: int, height: int, is_v2: bool):
    return clip.resized((width, height)) if is_v2 else clip.resize((width, height))


def _crop_box(clip, x1: int, y1: int, x2: int, y2: int, is_v2: bool):
    return clip.cropped(x1=x1, y1=y1, x2=x2, y2=y2) if is_v2 else clip.crop(x1=x1, y1=y1, x2=x2, y2=y2)


def _fit_vertical_1080x1920(clip, is_v2: bool):
    """Scale preserving aspect ratio and center-crop cleanly to 1080x1920 (9:16)."""
    target_w, target_h = 1080, 1920
    src_w, src_h = clip.size
    if not src_w or not src_h:
        return _resize_to_size(clip, target_w, target_h, is_v2)

    scale = max(target_w / src_w, target_h / src_h)
    scaled_w = max(target_w, int(round(src_w * scale)))
    scaled_h = max(target_h, int(round(src_h * scale)))
    resized = _resize_to_size(clip, scaled_w, scaled_h, is_v2)

    x_center = scaled_w / 2.0
    y_center = scaled_h / 2.0
    x1 = int(round(x_center - target_w / 2.0))
    y1 = int(round(y_center - target_h / 2.0))
    return _crop_box(resized, x1, y1, x1 + target_w, y1 + target_h, is_v2)


def _find_episode_dir(episode_id: str) -> Optional[Path]:
    if not EPISODES_DIR.exists():
        return None
    for item in EPISODES_DIR.iterdir():
        if item.is_dir() and (item.name == episode_id or item.name.startswith(f"{episode_id}_")):
            return item
    return None


def _collect_scene_assets(episode_id: str, media_dir: Path) -> List[Tuple[int, Dict[str, Any]]]:
    """
    Build ordered (scene_number, assets_dict) pairs from prompts.json first,
    with filename-based fallback for files inside media_dir.
    """
    scenes: Dict[int, Dict[str, Any]] = {}

    if PROMPTS_FILE.exists():
        try:
            all_prompts = json.loads(PROMPTS_FILE.read_text(encoding="utf-8"))
        except Exception:
            all_prompts = []
        for p in all_prompts:
            if p.get("episode_id") != episode_id:
                continue
            s_num = int(p.get("scene_number") or 1)
            entry = scenes.setdefault(
                s_num,
                {
                    "scene": p.get("scene") or f"Scene {s_num}",
                    "video": None,
                    "image": None,
                    "voice": None,
                    "prompts": [],
                },
            )
            entry["prompts"].append(p)
            rel_path = p.get("file_path")
            if p.get("status") == "fulfilled" and rel_path:
                abs_path = (BASE_DIR / rel_path).resolve()
                if abs_path.exists():
                    ptype = p.get("type")
                    if ptype in ("video", "image", "voice") and entry[ptype] is None:
                        entry[ptype] = abs_path

    if media_dir.exists():
        mapped_paths = {
            v for sc in scenes.values() for v in (sc["video"], sc["image"], sc["voice"]) if v is not None
        }
        for f in sorted(media_dir.iterdir()):
            if not f.is_file() or f.resolve() in mapped_paths:
                continue
            ext = f.suffix.lower()
            ptype = "video" if ext in VIDEO_EXTS else ("image" if ext in IMAGE_EXTS else ("voice" if ext in AUDIO_EXTS else None))
            if not ptype:
                continue
            m = re.search(r"(?:s|scene)[_\-\s]?(\d+)", f.stem.lower())
            s_num = int(m.group(1)) if m else 1
            entry = scenes.setdefault(
                s_num,
                {"scene": f"Scene {s_num}", "video": None, "image": None, "voice": None, "prompts": []},
            )
            if entry[ptype] is None:
                entry[ptype] = f.resolve()

    return sorted(scenes.items(), key=lambda item: item[0])


def get_episode_storyboard(episode_id: str) -> Dict[str, Any]:
    """Return ordered scene-by-scene preview payload with durations for UI storyboard."""
    ep_path = _find_episode_dir(episode_id)
    if not ep_path:
        return {"episode_id": episode_id, "scenes": [], "output_file": None}

    media_dir = ep_path / "media"
    output_file = ep_path / "final_render.mp4"
    ordered = _collect_scene_assets(episode_id, media_dir)
    ffmpeg_exe = _find_ffmpeg_exe()

    def _to_rel(p: Optional[Path]) -> Optional[str]:
        if not p:
            return None
        try:
            return str(p.relative_to(BASE_DIR)).replace("\\", "/")
        except Exception:
            return None

    scene_cards = []
    for s_num, assets in ordered:
        voice_prompt = next((x for x in assets["prompts"] if x.get("type") == "voice"), None)
        vid_dur = round(_probe_duration_ffmpeg(ffmpeg_exe, assets["video"], 0.0), 1) if (ffmpeg_exe and assets.get("video")) else None
        voice_dur = round(_probe_duration_ffmpeg(ffmpeg_exe, assets["voice"], 0.0), 1) if (ffmpeg_exe and assets.get("voice")) else None
        scene_cards.append({
            "scene_number": s_num,
            "scene": assets["scene"],
            "image_path": _to_rel(assets.get("image")),
            "video_path": _to_rel(assets.get("video")),
            "voice_path": _to_rel(assets.get("voice")),
            "video_duration": vid_dur,
            "voice_duration": voice_dur,
            "spoken_line": (voice_prompt or {}).get("prompt_text", ""),
        })

    music_path, music_vol = _find_episode_music(episode_id)
    music_rel = _to_rel(music_path)
    ep_meta = {}
    if EPISODES_FILE.exists():
        try:
            eps = json.loads(EPISODES_FILE.read_text(encoding="utf-8"))
            ep_meta = next((e for e in eps if e.get("id") == episode_id), {})
        except Exception:
            ep_meta = {}

    raw_cache = ep_path / "raw_no_music.mp4"
    ffmpeg_exe = _find_ffmpeg_exe()
    has_raw = _is_valid_mp4(ffmpeg_exe, raw_cache, min_dur=0.4) if ffmpeg_exe else raw_cache.exists()
    music_ver = int(music_path.stat().st_mtime * 1000) if (music_path and music_path.exists()) else None
    output_ver = int(output_file.stat().st_mtime * 1000) if output_file.exists() else None
    raw_ver = int(raw_cache.stat().st_mtime * 1000) if has_raw else None

    return {
        "episode_id": episode_id,
        "scenes": scene_cards,
        "output_file": _to_rel(output_file) if output_file.exists() else None,
        "output_version": output_ver,
        "raw_video_file": _to_rel(raw_cache) if has_raw else None,
        "raw_video_version": raw_ver,
        "ready_visuals": sum(1 for sc in scene_cards if sc["video_path"] or sc["image_path"]),
        "ready_voices": sum(1 for sc in scene_cards if sc["voice_path"]),
        "music_file": music_rel,
        "music_name": music_path.name if music_path else None,
        "music_volume": music_vol,
        "music_version": music_ver,
        "audio_cue": ep_meta.get("audio_cue"),
        "direct_edit": bool(ep_meta.get("direct_edit")),
        "source_video_url": ep_meta.get("source_video_url"),
        "channel_logo": get_channel_logo_info(),
        "video_edits": _normalize_video_edits(ep_meta.get("video_edits")),
    }


def _safe_replace_file(src: Path, dest: Path) -> None:
    """Atomically replace dest with src, retrying briefly if Chrome/Windows holds a transient handle."""
    last_err: Optional[Exception] = None
    for attempt in range(6):
        try:
            os.replace(str(src), str(dest))
            return
        except PermissionError as e:
            last_err = e
            time.sleep(0.15 * (attempt + 1))
    # Fallback copy+overwrite if replace across mount/lock still contends
    try:
        shutil.copy2(str(src), str(dest))
        if src.exists():
            src.unlink()
    except Exception as e:
        raise last_err or e


OVERLAY_POS_XY = {
    "top": (50.0, 14.0),
    "upper": (50.0, 26.0),
    "center": (50.0, 50.0),
    "lower": (50.0, 68.0),
    "bottom": (50.0, 78.0),
}

LOGO_POS_XY = {
    "top-right": (86.0, 10.0),
    "top-left": (14.0, 10.0),
    "bottom-right": (86.0, 86.0),
    "bottom-left": (14.0, 86.0),
    "center": (50.0, 50.0),
}


def _default_video_edits() -> Dict[str, Any]:
    return {
        "aspect_ratio": "9:16",
        "fit_mode": "crop",
        "rotation": 0,
        "flip_h": False,
        "zoom": 1.0,
        "pan_x": 0.0,
        "pan_y": 0.0,
        "speed": 1.0,
        "motion_effect": "none",
        "trim_start": 0.0,
        "trim_end": None,
        "color_preset": "none",
        "brightness": 0.0,
        "contrast": 1.0,
        "saturation": 1.0,
        "vignette": False,
        "sharpen": False,
        "overlay_text": "",
        "overlay_pos": "top",
        "overlay_x": 50.0,
        "overlay_y": 14.0,
        "overlay_size": 58,
        "overlay_style": "shadow",
        "overlay_start": 0.0,
        "overlay_end": None,
        "fade_in": False,
        "fade_out": False,
        "logo_enabled": False,
        "logo_pos": "top-right",
        "logo_x": 86.0,
        "logo_y": 10.0,
        "logo_size": 16.0,
        "logo_opacity": 0.88,
        "voice_volume": 1.0,
        "voice_eq": "none",
        "voice_effect": "none",
        "music_start": 0.0,
        "music_end": None,
        "music_fade_out": 1.2,
        "audio_cues": [],
        "impact_style": "none",
        "impact_beats": [],
        "impact_duration": 0.55,
        "impact_intensity": 1.0,
    }


def _normalize_video_edits(raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    base = _default_video_edits()
    if not isinstance(raw, dict):
        return base

    def _f(val: Any, default: float, lo: float, hi: float) -> float:
        try:
            if val is None or str(val).strip() == "":
                return default
            return max(lo, min(hi, float(val)))
        except Exception:
            return default

    def _opt_f(val: Any, lo: float, hi: float) -> Optional[float]:
        try:
            if val is None or str(val).strip() == "":
                return None
            return max(lo, min(hi, float(val)))
        except Exception:
            return None

    aspect = str(raw.get("aspect_ratio") or "9:16").strip()
    if aspect not in ("9:16", "16:9", "1:1", "4:5"):
        aspect = "9:16"

    fit_mode = str(raw.get("fit_mode") or "crop").strip().lower()
    if fit_mode not in ("crop", "blur"):
        fit_mode = "crop"

    try:
        rot = int(raw.get("rotation") or 0)
    except (TypeError, ValueError):
        rot = 0
    if rot not in (0, 90, 180, 270):
        rot = 0

    preset = str(raw.get("color_preset") or "none").strip().lower()
    if preset not in ("none", "vibrant", "warm", "moody", "cinematic", "bw"):
        preset = "none"

    ov_pos = str(raw.get("overlay_pos") or "top").strip().lower()
    if ov_pos not in ("top", "upper", "center", "lower", "bottom", "custom"):
        ov_pos = "top"
    ox_def, oy_def = OVERLAY_POS_XY.get(ov_pos, (50.0, 14.0))

    ov_style = str(raw.get("overlay_style") or "shadow").strip().lower()
    if ov_style not in ("shadow", "pill", "coral"):
        ov_style = "shadow"

    voice_eq = str(raw.get("voice_eq") or "none").strip().lower()
    if voice_eq not in ("none", "clean"):
        voice_eq = "none"

    voice_effect = str(raw.get("voice_effect") or ("clean" if voice_eq == "clean" else "none")).strip().lower()
    if voice_effect not in ("none", "clean", "rabbit", "deep"):
        voice_effect = "none"
    voice_eq = "clean" if voice_effect == "clean" else "none"

    motion_effect = str(raw.get("motion_effect") or "none").strip().lower()
    if motion_effect not in ("none", "ken_burns_in", "ken_burns_out", "pulse_beat", "handheld"):
        motion_effect = "none"

    logo_pos = str(raw.get("logo_pos") or "top-right").strip().lower()
    if logo_pos not in ("top-right", "top-left", "bottom-right", "bottom-left", "center", "custom"):
        logo_pos = "top-right"
    lx_def, ly_def = LOGO_POS_XY.get(logo_pos, (86.0, 10.0))

    ov_text = re.sub(r"[\r\n]+", " ", str(raw.get("overlay_text") or "")).strip()[:120]

    raw_cues = raw.get("audio_cues")
    norm_cues: List[Dict[str, Any]] = []
    if isinstance(raw_cues, list):
        for item in raw_cues[:12]:
            if not isinstance(item, dict):
                continue
            mode = str(item.get("mode") or "range").strip().lower()
            if mode not in ("range", "last"):
                mode = "range"
            c_start = round(_f(item.get("start"), 0.0, 0.0, 3600.0), 2)
            c_end = _opt_f(item.get("end"), 0.1, 3600.0)
            if c_end is not None and c_end <= c_start + 0.15:
                c_end = round(c_start + 0.5, 2)
            last_sec = round(_f(item.get("last_sec"), 4.0, 0.5, 120.0), 2)
            norm_cues.append({
                "mode": mode,
                "start": c_start,
                "end": round(c_end, 2) if c_end is not None else None,
                "last_sec": last_sec,
                "voice_pct": int(round(_f(item.get("voice_pct"), 20.0, 0.0, 160.0))),
                "music_pct": int(round(_f(item.get("music_pct"), 85.0, 0.0, 100.0))),
                "ramp": round(_f(item.get("ramp"), 0.5, 0.05, 2.5), 2),
            })

    imp_style = str(raw.get("impact_style") or "none").strip().lower()
    if imp_style not in ("none", "glass_crack", "tile_shatter", "slice_snap"):
        imp_style = "none"

    raw_beats = raw.get("impact_beats")
    beat_vals: List[float] = []
    if isinstance(raw_beats, str):
        for tok in re.split(r"[,;\s]+", raw_beats.strip()):
            if tok:
                try:
                    beat_vals.append(float(tok))
                except Exception:
                    pass
    elif isinstance(raw_beats, list):
        for b in raw_beats:
            try:
                beat_vals.append(float(b))
            except Exception:
                pass
    clean_beats: List[float] = []
    for bv in sorted(round(max(0.0, min(600.0, x)), 2) for x in beat_vals):
        if not clean_beats or bv - clean_beats[-1] >= 0.25:
            clean_beats.append(bv)
        if len(clean_beats) >= 8:
            break

    return {
        "aspect_ratio": aspect,
        "fit_mode": fit_mode,
        "rotation": rot,
        "flip_h": bool(raw.get("flip_h", False)),
        "zoom": round(_f(raw.get("zoom"), 1.0, 0.70, 1.70), 2),
        "pan_x": round(_f(raw.get("pan_x"), 0.0, -100.0, 100.0), 1),
        "pan_y": round(_f(raw.get("pan_y"), 0.0, -100.0, 100.0), 1),
        "speed": round(_f(raw.get("speed"), 1.0, 0.40, 3.00), 2),
        "motion_effect": motion_effect,
        "trim_start": round(_f(raw.get("trim_start"), 0.0, 0.0, 600.0), 2),
        "trim_end": _opt_f(raw.get("trim_end"), 0.2, 600.0),
        "color_preset": preset,
        "brightness": round(_f(raw.get("brightness"), 0.0, -0.30, 0.30), 2),
        "contrast": round(_f(raw.get("contrast"), 1.0, 0.70, 1.50), 2),
        "saturation": round(_f(raw.get("saturation"), 1.0, 0.0, 2.0), 2),
        "vignette": bool(raw.get("vignette", False)),
        "sharpen": bool(raw.get("sharpen", False)),
        "overlay_text": ov_text,
        "overlay_pos": ov_pos,
        "overlay_x": round(_f(raw.get("overlay_x"), ox_def, 8.0, 92.0), 1),
        "overlay_y": round(_f(raw.get("overlay_y"), oy_def, 6.0, 92.0), 1),
        "overlay_size": int(round(_f(raw.get("overlay_size"), 58.0, 32.0, 96.0))),
        "overlay_style": ov_style,
        "overlay_start": round(_f(raw.get("overlay_start"), 0.0, 0.0, 600.0), 2),
        "overlay_end": _opt_f(raw.get("overlay_end"), 0.3, 600.0),
        "fade_in": bool(raw.get("fade_in", False)),
        "fade_out": bool(raw.get("fade_out", False)),
        "logo_enabled": bool(raw.get("logo_enabled", False)),
        "logo_pos": logo_pos,
        "logo_x": round(_f(raw.get("logo_x"), lx_def, 5.0, 95.0), 1),
        "logo_y": round(_f(raw.get("logo_y"), ly_def, 5.0, 95.0), 1),
        "logo_size": round(_f(raw.get("logo_size"), 16.0, 8.0, 35.0), 1),
        "logo_opacity": round(_f(raw.get("logo_opacity"), 0.88, 0.15, 1.0), 2),
        "voice_volume": round(_f(raw.get("voice_volume"), 1.0, 0.0, 1.80), 2),
        "voice_eq": voice_eq,
        "voice_effect": voice_effect,
        "music_start": round(_f(raw.get("music_start"), 0.0, 0.0, 3600.0), 2),
        "music_end": _opt_f(raw.get("music_end"), 0.3, 3600.0),
        "music_fade_out": round(_f(raw.get("music_fade_out"), 1.2, 0.0, 4.0), 2),
        "audio_cues": norm_cues,
        "impact_style": imp_style,
        "impact_beats": clean_beats,
        "impact_duration": round(_f(raw.get("impact_duration"), 0.55, 0.25, 1.2), 2),
        "impact_intensity": round(_f(raw.get("impact_intensity"), 1.0, 0.4, 1.5), 2),
    }


def _read_episode_video_edits(episode_id: str) -> Dict[str, Any]:
    if EPISODES_FILE.exists():
        try:
            eps = json.loads(EPISODES_FILE.read_text(encoding="utf-8"))
            ep = next((e for e in eps if e.get("id") == episode_id), None)
            if ep:
                return _normalize_video_edits(ep.get("video_edits"))
        except Exception:
            pass
    return _default_video_edits()


def _find_episode_music(episode_id: str) -> Tuple[Optional[Path], float]:
    music_vol = 0.22
    music_file_rel: Optional[str] = None
    explicitly_cleared = False
    if EPISODES_FILE.exists():
        try:
            eps = json.loads(EPISODES_FILE.read_text(encoding="utf-8"))
            ep = next((e for e in eps if e.get("id") == episode_id), None)
            if ep:
                if ep.get("music_volume") is not None:
                    music_vol = max(0.0, min(1.0, float(ep["music_volume"])))
                if "music_file" in ep:
                    music_file_rel = ep.get("music_file")
                    if not music_file_rel:
                        explicitly_cleared = True
        except Exception:
            pass

    if explicitly_cleared:
        return None, music_vol

    if music_file_rel:
        cand = (BASE_DIR / music_file_rel).resolve()
        if cand.exists() and cand.is_file():
            return cand, music_vol

    ep_path = _find_episode_dir(episode_id)
    if ep_path:
        music_dir = ep_path / "music"
        if music_dir.exists():
            for f in sorted(music_dir.iterdir()):
                if f.is_file() and f.suffix.lower() in AUDIO_EXTS:
                    return f.resolve(), music_vol
    return None, music_vol


def set_episode_music(
    episode_id: str,
    filename: str,
    file_bytes: bytes,
    volume: Optional[float] = None,
) -> Dict[str, Any]:
    ep_path = _find_episode_dir(episode_id)
    if not ep_path:
        raise ValueError(f"Episode folder for {episode_id} not found")
    music_dir = ep_path / "music"
    music_dir.mkdir(parents=True, exist_ok=True)
    for old in music_dir.iterdir():
        if old.is_file():
            try:
                old.unlink()
            except OSError:
                pass
    safe_name = sanitize_filename(filename, fallback="trending_track.mp3")
    dest = music_dir / safe_name
    dest.write_bytes(file_bytes)
    rel = str(dest.relative_to(BASE_DIR)).replace("\\", "/")

    resolved_vol = max(0.0, min(1.0, float(volume))) if volume is not None else 0.22
    with DATA_LOCK:
        episodes = read_json(EPISODES_FILE, [])
        if isinstance(episodes, list):
            for ep in episodes:
                if ep.get("id") == episode_id:
                    if volume is None and ep.get("music_volume") is not None:
                        resolved_vol = max(0.0, min(1.0, float(ep["music_volume"])))
                    ep["music_file"] = rel
                    ep["music_volume"] = resolved_vol
                    write_json_atomic(ep_path / "meta.json", ep)
                    break
            write_json_atomic(EPISODES_FILE, episodes)

    return {
        "status": "success",
        "music_file": rel,
        "music_name": safe_name,
        "music_volume": resolved_vol,
        "music_version": int(dest.stat().st_mtime * 1000),
    }


def clear_episode_music(episode_id: str) -> Dict[str, Any]:
    ep_path = _find_episode_dir(episode_id)
    if ep_path and (ep_path / "music").exists():
        for f in (ep_path / "music").iterdir():
            if f.is_file():
                try:
                    f.unlink()
                except OSError:
                    pass
    found = False
    with DATA_LOCK:
        episodes = read_json(EPISODES_FILE, [])
        if isinstance(episodes, list):
            for ep in episodes:
                if ep.get("id") == episode_id:
                    ep["music_file"] = None
                    if ep_path:
                        write_json_atomic(ep_path / "meta.json", ep)
                    found = True
                    break
            if found:
                write_json_atomic(EPISODES_FILE, episodes)
    if not found and not ep_path:
        raise ValueError(f"Episode {episode_id} not found")
    return {"status": "success"}


def set_episode_music_volume(episode_id: str, volume: float) -> Dict[str, Any]:
    vol = max(0.0, min(1.0, float(volume)))
    ep_path = _find_episode_dir(episode_id)
    found = False
    with DATA_LOCK:
        episodes = read_json(EPISODES_FILE, [])
        if isinstance(episodes, list):
            for ep in episodes:
                if ep.get("id") == episode_id:
                    ep["music_volume"] = vol
                    if ep_path:
                        write_json_atomic(ep_path / "meta.json", ep)
                    found = True
                    break
            if found:
                write_json_atomic(EPISODES_FILE, episodes)
    if not found and not ep_path:
        raise ValueError(f"Episode {episode_id} not found")
    return {"status": "success", "music_volume": vol}


def _update_episode_render_state(episode_id: str, output_rel: str) -> None:
    with DATA_LOCK:
        if not EPISODES_FILE.exists():
            return
        episodes = read_json(EPISODES_FILE, [])
        if not isinstance(episodes, list):
            return

        updated_ep = None
        for ep in episodes:
            if ep.get("id") == episode_id:
                ep["output_file"] = output_rel
                if ep.get("status") not in ("scheduled", "published"):
                    ep["status"] = "ready"
                    ep["stage"] = "Assembled — Ready to Schedule"
                updated_ep = ep
                break

        if updated_ep:
            write_json_atomic(EPISODES_FILE, episodes)
            ep_dir = _find_episode_dir(episode_id)
            if ep_dir:
                write_json_atomic(ep_dir / "meta.json", updated_ep)


def _is_valid_mp4(ffmpeg_exe: str, video_path: Optional[Path], min_dur: float = 1.8) -> bool:
    """Verify an MP4 exists, has real size, both Video and Audio streams, and >= min_dur seconds."""
    if not video_path or not video_path.exists() or not video_path.is_file():
        return False
    try:
        if video_path.stat().st_size < 20_000:
            return False
        proc = subprocess.run(
            [ffmpeg_exe, "-i", str(video_path)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        info = proc.stderr or ""
        has_vid = "Video:" in info
        has_aud = "Audio:" in info
        m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", info)
        if not (has_vid and has_aud and m):
            return False
        dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
        return dur >= min_dur
    except Exception:
        return False


def _probe_video_info_ffmpeg(ffmpeg_exe: str, media_path: Path) -> Tuple[int, int, bool]:
    """Return (width, height, has_audio) for a video file using ffmpeg metadata."""
    try:
        proc = subprocess.run(
            [ffmpeg_exe, "-i", str(media_path)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        info = proc.stderr or ""
        has_aud = "Audio:" in info
        m = re.search(r"Stream #.*Video:.*?,\s*(\d{2,5})x(\d{2,5})", info)
        if m:
            return int(m.group(1)), int(m.group(2)), has_aud
        return 0, 0, has_aud
    except Exception:
        return 0, 0, False


def _find_channel_logo() -> Optional[Path]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    for ext in (".png", ".webp", ".jpg", ".jpeg"):
        cand = DATA_DIR / f"channel_logo{ext}"
        if cand.exists() and cand.is_file() and cand.stat().st_size > 100:
            return cand
    return None


def get_channel_logo_info() -> Dict[str, Any]:
    logo_path = _find_channel_logo()
    if not logo_path:
        return {"has_logo": False, "filename": None, "logo_url": None, "version": None}
    return {
        "has_logo": True,
        "filename": logo_path.name,
        "logo_url": "/api/studio/channel-logo/file",
        "version": int(logo_path.stat().st_mtime * 1000),
    }


def save_channel_logo(filename: str, file_bytes: bytes) -> Dict[str, Any]:
    ext = Path(filename or "").suffix.lower()
    if ext not in IMAGE_EXTS:
        raise ValueError("Unsupported logo image. Upload PNG (recommended), WEBP, or JPG.")
    if not file_bytes or len(file_bytes) < 64:
        raise ValueError("Uploaded channel logo image is empty or corrupted.")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    for old_ext in IMAGE_EXTS:
        old = DATA_DIR / f"channel_logo{old_ext}"
        if old.exists():
            try:
                old.unlink()
            except OSError:
                pass
    dest = DATA_DIR / f"channel_logo{ext}"
    dest.write_bytes(file_bytes)
    return get_channel_logo_info()


def clear_channel_logo() -> Dict[str, Any]:
    for ext in IMAGE_EXTS:
        cand = DATA_DIR / f"channel_logo{ext}"
        if cand.exists():
            try:
                cand.unlink()
            except OSError:
                pass
    return get_channel_logo_info()


def _logo_overlay_coords(
    pos: str,
    tw: int,
    th: int,
    lx_pct: Optional[float] = None,
    ly_pct: Optional[float] = None,
) -> Tuple[str, str]:
    if lx_pct is not None and ly_pct is not None:
        lx_r = max(0.05, min(0.95, float(lx_pct) / 100.0))
        ly_r = max(0.05, min(0.95, float(ly_pct) / 100.0))
        return (
            f"'max(12,min(W-w-12,W*{lx_r:.4f}-w/2))'",
            f"'max(12,min(H-h-12,H*{ly_r:.4f}-h/2))'",
        )
    margin = max(24, int(round(min(tw, th) * 0.035)))
    if pos == "top-left":
        return str(margin), str(margin)
    if pos == "bottom-left":
        return str(margin), f"H-h-{margin}"
    if pos == "bottom-right":
        return f"W-w-{margin}", f"H-h-{margin}"
    if pos == "center":
        return "(W-w)/2", "(H-h)/2"
    return f"W-w-{margin}", str(margin)


def replace_episode_source_video(
    episode_id: str,
    filename: str,
    file_bytes: bytes,
    preserve_edits: bool = True,
) -> Dict[str, Any]:
    """Normalize an uploaded/downloaded video clip (with guaranteed stereo audio) as episode source & render."""
    ext = Path(filename or "source.mp4").suffix.lower() or ".mp4"
    if ext not in VIDEO_EXTS:
        raise ValueError("Unsupported video format. Upload MP4, MOV, WEBM, or MKV.")
    if not file_bytes or len(file_bytes) < 4096:
        raise ValueError("Video file is empty or incomplete.")

    ffmpeg_exe = _find_ffmpeg_exe()
    if not ffmpeg_exe:
        raise RuntimeError("FFmpeg binary is required to process direct-edit clips.")

    with _get_episode_render_lock(episode_id):
        ep_path = _find_episode_dir(episode_id)
        if not ep_path:
            raise ValueError(f"Episode folder for {episode_id} not found")

        raw_cache_file = ep_path / "raw_no_music.mp4"
        output_file = ep_path / "final_render.mp4"
        tmp_norm = ep_path / f".raw_norm_{int(time.time() * 1000)}.mp4"

        with tempfile.TemporaryDirectory(prefix="yt_direct_src_") as tmp_dir:
            src_tmp = Path(tmp_dir) / f"input{ext}"
            src_tmp.write_bytes(file_bytes)
            _, _, has_audio = _probe_video_info_ffmpeg(ffmpeg_exe, src_tmp)
            src_dur = _probe_duration_ffmpeg(ffmpeg_exe, src_tmp, 15.0)

            cmd: List[str] = [ffmpeg_exe, "-y", "-i", str(src_tmp)]
            if not has_audio:
                cmd += ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"]

            max_dim_w, max_dim_h = (864, 1536) if _is_low_mem_env() else (1600, 1600)
            vf = f"scale='min({max_dim_w},iw)':'min({max_dim_h},ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30,setsar=1,format=yuv420p"
            cmd += [
                "-vf", vf,
                "-map", "0:v:0",
                "-map", "0:a:0" if has_audio else "1:a:0",
                "-c:v", "libx264", *_ffmpeg_encode_flags("fast"), *_ffmpeg_quality_flags("19"), "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
                "-shortest",
                "-movflags", "+faststart",
                str(tmp_norm),
            ]
            proc = _run_ffmpeg_with_progress(
                cmd,
                expected_dur=max(1.0, src_dur),
                start_pct=20,
                end_pct=85,
                episode_id=None,
                stage_label="Preparing clip...",
                timeout_sec=_ffmpeg_timeout_sec(),
            )
            if proc.returncode != 0 or not _is_valid_mp4(ffmpeg_exe, tmp_norm, min_dur=0.4):
                err_tail = (proc.stderr or proc.stdout)[-400:] if proc.returncode != 0 else "Invalid video stream."
                if tmp_norm.exists():
                    tmp_norm.unlink(missing_ok=True)
                raise RuntimeError(f"Could not process video clip: {err_tail}")

            _safe_replace_file(tmp_norm, raw_cache_file)

        edits = _read_episode_video_edits(episode_id) if preserve_edits else _default_video_edits()
        music_path, music_vol = _find_episode_music(episode_id)
        _apply_edits_and_music_ffmpeg(ffmpeg_exe, raw_cache_file, music_path, music_vol, edits, output_file)
        output_rel = str(output_file.relative_to(BASE_DIR)).replace("\\", "/")
        _update_episode_render_state(episode_id, output_rel)

        return {
            "status": "ready",
            "message": f"Loaded clip ({filename}) — ready for editing & upload!",
            "output_file": output_rel,
            "output_version": int(output_file.stat().st_mtime * 1000) if output_file.exists() else None,
            "raw_video_file": str(raw_cache_file.relative_to(BASE_DIR)).replace("\\", "/"),
            "raw_video_version": int(raw_cache_file.stat().st_mtime * 1000) if raw_cache_file.exists() else None,
            "video_edits": edits,
        }


def _level_ratio_to_gain(ratio: float) -> float:
    """Map normalized 0.0-1.6 UI percentage smoothly to perceptual acoustic amplitude gain."""
    r = max(0.0, float(ratio))
    if r <= 0.001:
        return 0.0
    if r <= 1.0:
        return round(r ** 1.65, 4)
    return round(1.0 + (r - 1.0) * 1.35, 4)


def _aspect_dimensions(aspect_ratio: str) -> Tuple[int, int]:
    if _is_low_mem_env():
        return {
            "16:9": (1536, 864),
            "1:1": (864, 864),
            "4:5": (864, 1080),
        }.get(aspect_ratio, (864, 1536))
    return {
        "16:9": (1600, 900),
        "1:1": (900, 900),
        "4:5": (896, 1120),
    }.get(aspect_ratio, (900, 1600))


def _find_drawtext_font() -> Optional[str]:
    candidates = [
        Path("C:/Windows/Fonts/arialbd.ttf"),
        Path("C:/Windows/Fonts/segoeuib.ttf"),
        Path("C:/Windows/Fonts/arial.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
        Path("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"),
    ]
    for p in candidates:
        if p.exists():
            return str(p).replace("\\", "/").replace(":", "\\:")
    return None


def _escape_drawtext_text(raw: str) -> str:
    txt = re.sub(r"[\r\n]+", " ", raw or "").strip()
    txt = txt.replace("\\", "\\\\")
    txt = txt.replace(":", "\\:")
    txt = txt.replace("'", "\\'")
    txt = txt.replace("%", "\\%")
    return txt


def _has_visual_edits(edits: Dict[str, Any]) -> bool:
    imp_style = str(edits.get("impact_style") or "none").strip().lower()
    imp_beats = edits.get("impact_beats") or []
    return (
        str(edits.get("aspect_ratio") or "9:16") != "9:16"
        or str(edits.get("fit_mode") or "crop") != "crop"
        or int(edits.get("rotation") or 0) != 0
        or bool(edits.get("flip_h"))
        or abs(float(edits.get("zoom", 1.0)) - 1.0) > 0.01
        or abs(float(edits.get("speed", 1.0)) - 1.0) > 0.01
        or str(edits.get("motion_effect") or "none") != "none"
        or (imp_style != "none" and len(imp_beats) > 0)
        or float(edits.get("trim_start") or 0.0) > 0.01
        or edits.get("trim_end") is not None
        or str(edits.get("color_preset") or "none") != "none"
        or abs(float(edits.get("brightness") or 0.0)) > 0.005
        or abs(float(edits.get("contrast") or 1.0) - 1.0) > 0.01
        or abs(float(edits.get("saturation") or 1.0) - 1.0) > 0.01
        or bool(edits.get("vignette"))
        or bool(edits.get("sharpen"))
        or bool(str(edits.get("overlay_text") or "").strip())
        or bool(edits.get("fade_in"))
        or bool(edits.get("fade_out"))
        or (bool(edits.get("logo_enabled")) and _find_channel_logo() is not None)
    )


def _has_audio_edits(edits: Dict[str, Any]) -> bool:
    return (
        abs(float(edits.get("voice_volume", 1.0)) - 1.0) > 0.01
        or str(edits.get("voice_eq") or "none") != "none"
        or str(edits.get("voice_effect") or "none") != "none"
        or float(edits.get("music_start") or 0.0) > 0.01
        or edits.get("music_end") is not None
        or abs(float(edits.get("music_fade_out", 1.2)) - 1.2) > 0.05
        or bool(edits.get("audio_cues"))
    )


def _resolve_audio_cues(
    cues: List[Dict[str, Any]],
    total_dur: float,
    gain_mult: float = 1.0,
) -> Tuple[List[Tuple[float, float, float, float, bool]], List[Tuple[float, float, float, float, bool]]]:
    """Resolve user audio cues into (voice_targets, music_targets) for [0, total_dur]."""
    v_targets: List[Tuple[float, float, float, float, bool]] = []
    m_targets: List[Tuple[float, float, float, float, bool]] = []
    for cue in cues or []:
        if not isinstance(cue, dict):
            continue
        mode = str(cue.get("mode") or "range").lower()
        if mode == "last":
            last_s = max(0.5, float(cue.get("last_sec") or 4.0))
            s = max(0.0, total_dur - last_s)
            e = total_dur
            hold_end = True
        else:
            s = max(0.0, float(cue.get("start") or 0.0))
            raw_e = cue.get("end")
            e = min(total_dur, float(raw_e)) if raw_e is not None else total_dur
            hold_end = raw_e is None or e >= total_dur - 0.04
        if s >= total_dur - 0.05 or e <= s + 0.12:
            continue
        ramp = max(0.05, min(float(cue.get("ramp") or 0.5), (e - s) * 0.48))
        vg = _level_ratio_to_gain(float(cue.get("voice_pct", 20)) / 100.0) * gain_mult
        mg = _level_ratio_to_gain(float(cue.get("music_pct", 85)) / 100.0) * gain_mult
        v_targets.append((s, e, vg, ramp, hold_end))
        m_targets.append((s, e, mg, ramp, hold_end))
    return v_targets, m_targets


def _build_audio_envelope_expr(
    base_gain: float,
    targets: List[Tuple[float, float, float, float, bool]],
) -> str:
    """Build frame-evaluated FFmpeg volume expression blending smoothly across all cues."""
    expr = f"{base_gain:.4f}"
    for s, e, tg, ramp, hold_end in targets:
        r = max(0.05, ramp)
        w = (
            f"min(1,(t-{s:.3f})/{r:.3f})"
            if hold_end
            else f"min(1,min((t-{s:.3f})/{r:.3f},({e:.3f}-t)/{r:.3f}))"
        )
        delta = tg - base_gain
        inside = f"{base_gain:.4f}+({delta:.4f})*{w}"
        expr = f"if(between(t,{s:.3f},{e:.3f}),{inside},{expr})"
    return f"'{expr}'"


def _render_shatter_beat_clip(
    ffmpeg_exe: str,
    src_video_path: Path,
    t0: float,
    t1: float,
    tw: int,
    th: int,
    style: str,
    intensity: float,
    beat_idx: int,
    work_dir: Path,
) -> Optional[Tuple[Path, float, float]]:
    """Extract [t0, t1] frames, apply crack/shatter + rapid rejoin via Pillow, and return (clip_path, exact_t0, exact_t1)."""
    from PIL import Image, ImageChops, ImageDraw, ImageEnhance

    win_dur = max(0.20, t1 - t0)
    beat_dir = work_dir / f"beat_{beat_idx:02d}"
    beat_dir.mkdir(parents=True, exist_ok=True)
    in_pat = beat_dir / "in_%04d.png"
    out_pat = beat_dir / "out_%04d.png"

    ext_cmd = [
        ffmpeg_exe, "-y",
        "-ss", f"{t0:.3f}",
        "-t", f"{win_dur:.3f}",
        "-i", str(src_video_path),
        "-vf", f"scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},fps=30,setsar=1",
        str(in_pat),
    ]
    ext_proc = subprocess.run(ext_cmd, capture_output=True, text=True, timeout=60)
    if ext_proc.returncode != 0:
        return None

    in_frames = sorted(beat_dir.glob("in_*.png"))
    n_frames = len(in_frames)
    if n_frames < 3:
        return None

    rng = random.Random(7103 + beat_idx * 97)
    min_dim = float(min(tw, th))
    inten = max(0.4, min(1.5, float(intensity)))

    # Precompute geometry for deterministic shard trajectories across frames
    polygons: List[Tuple[List[Tuple[float, float]], float, float, float]] = []
    if style == "glass_crack":
        cols, rows = 3, 5
        cw, ch = tw / float(cols), th / float(rows)
        verts: List[List[Tuple[float, float]]] = []
        for r in range(rows + 1):
            row_pts: List[Tuple[float, float]] = []
            for c in range(cols + 1):
                px = c * cw
                py = r * ch
                if 0 < c < cols:
                    px += rng.uniform(-cw * 0.28, cw * 0.28)
                if 0 < r < rows:
                    py += rng.uniform(-ch * 0.28, ch * 0.28)
                row_pts.append((px, py))
            verts.append(row_pts)
        for r in range(rows):
            for c in range(cols):
                p00 = verts[r][c]
                p10 = verts[r][c + 1]
                p11 = verts[r + 1][c + 1]
                p01 = verts[r + 1][c]
                tris = [
                    [p00, p10, p11],
                    [p00, p11, p01],
                ] if ((r + c) % 2 == 0) else [
                    [p00, p10, p01],
                    [p10, p11, p01],
                ]
                for tri in tris:
                    cx = sum(pt[0] for pt in tri) / 3.0
                    cy = sum(pt[1] for pt in tri) / 3.0
                    vx = cx - tw * 0.5
                    vy = cy - th * 0.5
                    norm = max(1.0, math.hypot(vx, vy))
                    dx = (vx / norm) * rng.uniform(0.6, 1.35) + rng.uniform(-0.25, 0.25)
                    dy = (vy / norm) * rng.uniform(0.6, 1.35) + rng.uniform(-0.25, 0.25)
                    rot = rng.uniform(-14.0, 14.0)
                    polygons.append((tri, dx, dy, rot))
    elif style == "tile_shatter":
        cols, rows = 4, 6
        cw, ch = tw / float(cols), th / float(rows)
        for r in range(rows):
            for c in range(cols):
                x0, y0 = c * cw, r * ch
                x1, y1 = min(float(tw), (c + 1) * cw), min(float(th), (r + 1) * ch)
                cx = (x0 + x1) * 0.5 - tw * 0.5
                cy = (y0 + y1) * 0.5 - th * 0.5
                norm = max(1.0, math.hypot(cx, cy))
                dx = (cx / norm) * rng.uniform(0.65, 1.35)
                dy = (cy / norm) * rng.uniform(0.65, 1.35)
                rot = rng.uniform(-16.0, 16.0)
                polygons.append(([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], dx, dy, rot))

    # Pre-rasterize polygon alpha masks & bounding boxes once per beat
    shard_masks: List[Tuple[Tuple[int, int, int, int], Any, float, float, float, List[Tuple[float, float]]]] = []
    if polygons:
        for pts, dx, dy, rot in polygons:
            xs = [pt[0] for pt in pts]
            ys = [pt[1] for pt in pts]
            bx0 = max(0, int(math.floor(min(xs))) - 1)
            by0 = max(0, int(math.floor(min(ys))) - 1)
            bx1 = min(tw, int(math.ceil(max(xs))) + 1)
            by1 = min(th, int(math.ceil(max(ys))) + 1)
            if bx1 <= bx0 or by1 <= by0:
                continue
            m = Image.new("L", (bx1 - bx0, by1 - by0), 0)
            md = ImageDraw.Draw(m)
            local_pts = [(pt[0] - bx0, pt[1] - by0) for pt in pts]
            md.polygon(local_pts, fill=255)
            shard_masks.append(((bx0, by0, bx1, by1), m, dx, dy, rot, local_pts))

    for k, src_png in enumerate(in_frames):
        u = k / float(max(1, n_frames - 1))
        # Rapid crack-burst (0..0.35) followed by tight magnetic snap rejoin (0.35..1.0)
        p = (1.0 - (1.0 - u / 0.35) ** 2) if u <= 0.35 else ((1.0 - u) / 0.65) ** 2.2
        p = max(0.0, min(1.0, p))

        out_png = beat_dir / f"out_{k + 1:04d}.png"
        with Image.open(src_png).convert("RGBA") as frame_rgba:
            if p < 0.015:
                frame_rgba.convert("RGB").save(out_png)
                continue

            if style == "slice_snap":
                bands = 12
                band_h = th / float(bands)
                canvas = Image.new("RGBA", (tw, th), (6, 9, 14, 255))
                max_shift = tw * 0.13 * p * inten
                # Subtle chromatic channel split on frame during shear
                r_ch, g_ch, b_ch, a_ch = frame_rgba.split()
                rgb_shift = max(1, int(round(8 * p * inten)))
                r_ch = ImageChops.offset(r_ch, rgb_shift, 0)
                b_ch = ImageChops.offset(b_ch, -rgb_shift, 0)
                split_rgba = Image.merge("RGBA", (r_ch, g_ch, b_ch, a_ch))
                for bi in range(bands):
                    y0 = int(round(bi * band_h))
                    y1 = th if bi == bands - 1 else int(round((bi + 1) * band_h))
                    if y1 <= y0:
                        continue
                    direction = -1.0 if (bi % 2 == 0) else 1.0
                    band_mult = 0.55 + (bi % 3) * 0.25
                    shift_x = int(round(direction * max_shift * band_mult))
                    strip = split_rgba.crop((0, y0, tw, y1))
                    canvas.paste(strip, (shift_x, y0), strip)
                if p > 0.2:
                    d_over = ImageDraw.Draw(canvas)
                    for bi in range(1, bands):
                        ly = int(round(bi * band_h))
                        alpha_c = int(round(130 * p))
                        d_over.line([(0, ly), (tw, ly)], fill=(120, 245, 255, alpha_c), width=max(1, int(round(2 * p))))
                out_img = canvas.convert("RGB")
            else:
                # Deep dark dimmed ghost backdrop behind separated shards
                dark_bg = ImageEnhance.Brightness(frame_rgba.convert("RGB")).enhance(0.24).convert("RGBA")
                canvas = Image.alpha_composite(
                    Image.new("RGBA", (tw, th), (5, 7, 11, 255)),
                    dark_bg,
                )
                spread = min_dim * 0.055 * p * inten
                for bbox, mask_l, dx, dy, rot_deg, local_pts in shard_masks:
                    bx0, by0, bx1, by1 = bbox
                    piece = frame_rgba.crop(bbox).copy()
                    piece.putalpha(mask_l)
                    if style == "glass_crack" and p > 0.08:
                        pd = ImageDraw.Draw(piece)
                        glow_alpha = int(round(190 * p))
                        pd.line([*local_pts, local_pts[0]], fill=(215, 248, 255, glow_alpha), width=max(1, int(round(2 * inten))))
                    ang = rot_deg * p * inten
                    if abs(ang) > 0.4:
                        piece = piece.rotate(ang, resample=Image.BICUBIC, expand=True)
                    pw, ph = piece.size
                    orig_cx = (bx0 + bx1) * 0.5 + dx * spread
                    orig_cy = (by0 + by1) * 0.5 + dy * spread
                    px = int(round(orig_cx - pw * 0.5))
                    py = int(round(orig_cy - ph * 0.5))
                    canvas.alpha_composite(piece, (px, py))
                out_img = canvas.convert("RGB")

            # Sharp impact flash on crack onset and final rejoin lock
            flash_gain = 1.0
            if 0.02 <= u <= 0.16:
                flash_gain += 0.34 * inten * math.sin(((u - 0.02) / 0.14) * math.pi)
            elif 0.85 <= u <= 0.97:
                flash_gain += 0.24 * inten * math.sin(((u - 0.85) / 0.12) * math.pi)
            if flash_gain > 1.01:
                out_img = ImageEnhance.Brightness(out_img).enhance(flash_gain)
            out_img.save(out_png)
        try:
            src_png.unlink(missing_ok=True)
        except OSError:
            pass

    out_clip = beat_dir / f"beat_{beat_idx:02d}.mp4"
    enc_cmd = [
        ffmpeg_exe, "-y",
        "-framerate", "30",
        "-i", str(out_pat),
        "-c:v", "libx264", *_ffmpeg_encode_flags("fast"), *_ffmpeg_quality_flags("18"),
        "-pix_fmt", "yuv420p",
        "-r", "30",
        str(out_clip),
    ]
    enc_proc = subprocess.run(enc_cmd, capture_output=True, text=True, timeout=90)
    for fp in beat_dir.glob("out_*.png"):
        try:
            fp.unlink(missing_ok=True)
        except OSError:
            pass
    if enc_proc.returncode != 0 or not out_clip.exists():
        return None
    exact_dur = n_frames / 30.0
    return out_clip, t0, min(t0 + exact_dur, t0 + win_dur + 0.04)


def _apply_impact_shatter_fx(
    ffmpeg_exe: str,
    base_video_path: Path,
    mixed_wav_path: Path,
    output_tmp_path: Path,
    edits: Dict[str, Any],
    total_dur: float,
    tw: int,
    th: int,
    work_dir: Path,
    episode_id: Optional[str],
    progress_range: Tuple[int, int],
) -> subprocess.CompletedProcess:
    """Apply beat-synced crack/shatter & rejoin segments onto base_video_path cleanly with mixed audio."""
    imp_style = str(edits.get("impact_style") or "none").lower()
    raw_beats = [float(b) for b in (edits.get("impact_beats") or []) if 0.0 <= float(b) < max(0.2, total_dur - 0.15)]
    win_dur = max(0.25, min(1.2, float(edits.get("impact_duration") or 0.55)))
    intensity = float(edits.get("impact_intensity") or 1.0)

    windows: List[Tuple[float, float]] = []
    for b in sorted(raw_beats):
        t0 = max(0.0, b)
        if windows and t0 < windows[-1][1] + 0.04:
            t0 = windows[-1][1] + 0.04
        t1 = min(total_dur, t0 + win_dur)
        if t1 - t0 >= 0.20:
            windows.append((t0, t1))

    built_beats: List[Tuple[Path, float, float]] = []
    total_wins = max(1, len(windows))
    p_start, p_end = progress_range
    p_mid = p_start + max(1, int((p_end - p_start) * 0.55))

    for i, (t0, t1) in enumerate(windows):
        if episode_id:
            pct_now = p_start + int((i / total_wins) * max(1, p_mid - p_start))
            _set_assembly_progress(episode_id, stage=f"Rendering impact beat {i + 1}/{total_wins}...", pct=pct_now)
        res = _render_shatter_beat_clip(
            ffmpeg_exe=ffmpeg_exe,
            src_video_path=base_video_path,
            t0=t0,
            t1=t1,
            tw=tw,
            th=th,
            style=imp_style,
            intensity=intensity,
            beat_idx=i,
            work_dir=work_dir,
        )
        if res:
            built_beats.append(res)

    if not built_beats:
        shutil.copy2(str(base_video_path), str(output_tmp_path))
        return subprocess.CompletedProcess(args=[], returncode=0, stdout="", stderr="")

    # Stitch kept slices of base_video_path cleanly with rendered beat segments
    split_specs: List[Tuple[str, float, float, Optional[int]]] = []
    cursor = 0.0
    for idx, (clip_path, b_t0, b_t1) in enumerate(built_beats):
        if b_t0 > cursor + 0.04:
            split_specs.append(("keep", cursor, b_t0, None))
        split_specs.append(("fx", b_t0, b_t1, idx))
        cursor = b_t1
    if cursor < total_dur - 0.04:
        split_specs.append(("keep", cursor, total_dur, None))

    keep_count = sum(1 for k, _, _, _ in split_specs if k == "keep")
    cmd: List[str] = [ffmpeg_exe, "-y", "-i", str(base_video_path), "-i", str(mixed_wav_path)]
    fx_input_offset = 2
    for clip_path, _, _, _ in built_beats:
        cmd += ["-i", str(clip_path)]

    fg_parts: List[str] = []
    if keep_count > 1:
        keep_labels = [f"[ks{i}]" for i in range(keep_count)]
        fg_parts.append(f"[0:v]split={keep_count}{''.join(keep_labels)}")
    elif keep_count == 1:
        fg_parts.append("[0:v]copy[ks0]")

    concat_inputs: List[str] = []
    keep_cursor = 0
    for seg_idx, (kind, s0, s1, fx_idx) in enumerate(split_specs):
        lbl = f"[seg{seg_idx}]"
        if kind == "keep":
            src_lbl = f"[ks{keep_cursor}]"
            keep_cursor += 1
            fg_parts.append(f"{src_lbl}trim=start={s0:.3f}:end={s1:.3f},setpts=PTS-STARTPTS,fps=30,setsar=1,format=yuv420p{lbl}")
        else:
            in_idx = fx_input_offset + int(fx_idx or 0)
            fg_parts.append(f"[{in_idx}:v]setpts=PTS-STARTPTS,fps=30,setsar=1,format=yuv420p{lbl}")
        concat_inputs.append(lbl)

    fg_parts.append(f"{''.join(concat_inputs)}concat=n={len(concat_inputs)}:v=1:a=0,fps=30,format=yuv420p[vout]")

    cmd += [
        "-filter_complex", ";".join(fg_parts),
        "-map", "[vout]",
        "-map", "1:a:0",
        "-c:v", "libx264", *_ffmpeg_encode_flags("fast"), *_ffmpeg_quality_flags("18"), "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
        "-t", f"{total_dur:.3f}",
        "-shortest",
        "-movflags", "+faststart",
        str(output_tmp_path),
    ]
    return _run_ffmpeg_with_progress(
        cmd,
        expected_dur=total_dur,
        start_pct=p_mid,
        end_pct=p_end,
        episode_id=episode_id,
        stage_label="Finalizing beat shatter & mix...",
        timeout_sec=_ffmpeg_timeout_sec(),
    )


def _atempo_chain(speed: float) -> str:
    s = max(0.25, min(4.0, float(speed)))
    parts: List[str] = []
    while s > 2.0 + 1e-4:
        parts.append("atempo=2.0")
        s /= 2.0
    while s < 0.5 - 1e-4:
        parts.append("atempo=0.5")
        s /= 0.5
    parts.append(f"atempo={s:.4f}")
    return ",".join(parts)


def _apply_edits_and_music_ffmpeg(
    ffmpeg_exe: str,
    raw_video_path: Path,
    music_path: Optional[Path],
    music_vol: float,
    edits: Optional[Dict[str, Any]],
    output_file: Path,
    episode_id: Optional[str] = None,
    progress_range: Tuple[int, int] = (89, 99),
) -> None:
    """Apply zoom/pan/trim/speed/color/fades, voice gain, audio cut, and backing music atomically."""
    ed = _normalize_video_edits(edits)
    raw_dur = _probe_duration_ffmpeg(ffmpeg_exe, raw_video_path, 30.0)

    t_start = max(0.0, min(max(0.0, raw_dur - 0.5), float(ed["trim_start"] or 0.0)))
    t_end_raw = ed.get("trim_end")
    t_end = min(raw_dur, float(t_end_raw)) if (t_end_raw is not None and float(t_end_raw) > t_start + 0.3) else raw_dur
    trimmed_dur = max(0.4, t_end - t_start)

    speed = float(ed["speed"] or 1.0)
    effective_dur = max(0.3, trimmed_dur / speed)

    audio_cues = ed.get("audio_cues") or []
    has_cue_music = any(int(c.get("music_pct", 0)) > 0 for c in audio_cues)
    has_music = bool(music_path and music_path.exists() and (music_vol > 0.005 or has_cue_music))
    need_visual = _has_visual_edits(ed)
    need_audio = has_music or need_visual or _has_audio_edits(ed)
    want_impact_fx = (
        str(ed.get("impact_style") or "none") != "none"
        and any(0.0 <= float(b) < max(0.2, effective_dur - 0.15) for b in (ed.get("impact_beats") or []))
    )

    tmp_out = output_file.with_name(f".{output_file.stem}.tmp_{int(time.time() * 1000)}{output_file.suffix}")

    if not need_visual and not need_audio:
        shutil.copy2(str(raw_video_path), str(tmp_out))
        _safe_replace_file(tmp_out, output_file)
        return

    with tempfile.TemporaryDirectory(prefix="yt_edit_") as edit_tmp:
        edit_tmp_dir = Path(edit_tmp)
        effective_music: Optional[Path] = None

        if has_music and music_path is not None:
            track_dur = _probe_duration_ffmpeg(ffmpeg_exe, music_path, 30.0)
            m_start = max(0.0, float(ed["music_start"] or 0.0))
            if m_start >= max(0.0, track_dur - 0.3):
                m_start = 0.0
            m_end_raw = ed.get("music_end")
            m_end = min(track_dur, float(m_end_raw)) if (m_end_raw is not None and float(m_end_raw) > m_start + 0.3) else None

            if m_start > 0.01 or m_end is not None:
                cut_wav = edit_tmp_dir / "music_cut.wav"
                # Output seeking (-ss after -i) gives sample-accurate chorus/drop cuts on VBR MP3s
                cut_cmd = [ffmpeg_exe, "-y", "-i", str(music_path)]
                if m_start > 0.01:
                    cut_cmd += ["-ss", f"{m_start:.3f}"]
                if m_end is not None:
                    cut_dur = max(0.3, m_end - m_start)
                    cut_cmd += ["-t", f"{cut_dur:.3f}"]
                cut_cmd += ["-vn", "-ar", "44100", "-ac", "2", str(cut_wav)]
                cut_proc = subprocess.run(cut_cmd, capture_output=True, text=True, timeout=120)
                if cut_proc.returncode == 0 and cut_wav.exists() and cut_wav.stat().st_size > 1000:
                    effective_music = cut_wav
                else:
                    effective_music = music_path
            else:
                effective_music = music_path

        # Build video filter chain if visual edits are present
        logo_path: Optional[Path] = _find_channel_logo() if ed.get("logo_enabled") else None
        tw, th = _aspect_dimensions(ed.get("aspect_ratio", "9:16"))
        v_steps: List[str] = []
        v_post_steps: List[str] = []
        if need_visual:
            src_w, src_h, _ = _probe_video_info_ffmpeg(ffmpeg_exe, raw_video_path)
            if t_start > 0.01 or t_end < raw_dur - 0.05:
                v_steps.append(f"trim=start={t_start:.3f}:end={t_end:.3f},setpts=PTS-STARTPTS")
            if abs(speed - 1.0) > 0.01:
                v_steps.append(f"setpts=PTS/{speed:.4f}")

            rot = int(ed.get("rotation") or 0)
            if rot == 90:
                v_steps.append("transpose=1")
            elif rot == 180:
                v_steps.append("transpose=2,transpose=2")
            elif rot == 270:
                v_steps.append("transpose=2")
            if ed.get("flip_h"):
                v_steps.append("hflip")

            zoom = float(ed["zoom"])
            pan_x = float(ed["pan_x"])
            pan_y = float(ed["pan_y"])

            needs_refit = (
                ed.get("aspect_ratio", "9:16") != "9:16"
                or rot in (90, 270)
                or (src_w > 0 and src_h > 0 and (src_w != tw or src_h != th))
            )
            if needs_refit:
                if ed.get("fit_mode") == "blur" and zoom <= 1.01:
                    zw_fit = (int(round(tw * zoom)) // 2) * 2
                    zh_fit = (int(round(th * zoom)) // 2) * 2
                    bw = max(160, (tw // 4 // 2) * 2)
                    bh = max(160, (th // 4 // 2) * 2)
                    v_steps.append(
                        f"split[fg_src][bg_src];"
                        f"[bg_src]scale={bw}:{bh}:force_original_aspect_ratio=increase,crop={bw}:{bh},gblur=sigma=8,scale={tw}:{th}:flags=bilinear,setsar=1,eq=brightness=-0.20[bg];"
                        f"[fg_src]scale={zw_fit}:{zh_fit}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[fg];"
                        f"[bg][fg]overlay=(W-w)/2:(H-h)/2"
                    )
                else:
                    v_steps.append(f"scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},setsar=1")

            if zoom > 1.01:
                zw = (int(round(tw * zoom)) // 2) * 2
                zh = (int(round(th * zoom)) // 2) * 2
                max_x = max(0, zw - tw)
                max_y = max(0, zh - th)
                cx = int(round((pan_x + 100.0) / 200.0 * max_x))
                cy = int(round((pan_y + 100.0) / 200.0 * max_y))
                v_steps.append(f"scale={zw}:{zh}:flags=lanczos,crop={tw}:{th}:{cx}:{cy},setsar=1")
            elif zoom < 0.99 and (not needs_refit or ed.get("fit_mode") != "blur"):
                zw = max(320, (int(round(tw * zoom)) // 2) * 2)
                zh = max(320, (int(round(th * zoom)) // 2) * 2)
                bw = max(160, (tw // 4 // 2) * 2)
                bh = max(160, (th // 4 // 2) * 2)
                v_steps.append(
                    f"split[fg_src][bg_src];"
                    f"[bg_src]scale={bw}:{bh}:force_original_aspect_ratio=increase,crop={bw}:{bh},gblur=sigma=6,scale={tw}:{th}:flags=bilinear,setsar=1,eq=brightness=-0.18[bg];"
                    f"[fg_src]scale={zw}:{zh}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[fg];"
                    f"[bg][fg]overlay=(W-w)/2:(H-h)/2"
                )

            preset = ed["color_preset"]
            if preset == "vibrant":
                v_steps.append("eq=contrast=1.08:saturation=1.22:brightness=0.02")
            elif preset == "warm":
                v_steps.append("eq=contrast=1.05:saturation=1.12:brightness=0.03,colorbalance=rs=0.05:gs=0.01:bs=-0.05")
            elif preset == "moody":
                v_steps.append("eq=contrast=1.16:saturation=0.88:brightness=-0.04")
            elif preset == "cinematic":
                v_steps.append("eq=contrast=1.12:saturation=0.94:brightness=-0.02,colorbalance=rs=-0.02:gs=0.01:bs=0.04")
            elif preset == "bw":
                v_steps.append("hue=s=0,eq=contrast=1.12")

            bright = float(ed.get("brightness") or 0.0)
            cont = float(ed.get("contrast") or 1.0)
            sat = float(ed.get("saturation") or 1.0)
            if abs(bright) > 0.005 or abs(cont - 1.0) > 0.01 or abs(sat - 1.0) > 0.01:
                v_steps.append(f"eq=brightness={bright:.2f}:contrast={cont:.2f}:saturation={sat:.2f}")

            if ed.get("sharpen"):
                v_steps.append("unsharp=5:5:0.75:5:5:0.0")
            if ed.get("vignette"):
                v_steps.append("vignette=PI/5")

            mot = str(ed.get("motion_effect") or "none")
            if mot == "ken_burns_in":
                v_steps.append(f"fps=30,zoompan=z='min(1.16,1+0.0018*on)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={tw}x{th}:fps=30,setsar=1")
            elif mot == "ken_burns_out":
                v_steps.append(f"fps=30,zoompan=z='max(1.0,1.16-0.0018*on)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={tw}x{th}:fps=30,setsar=1")
            elif mot == "pulse_beat":
                v_steps.append(f"fps=30,zoompan=z='1.03+0.03*sin(on*0.21)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={tw}x{th}:fps=30,setsar=1")
            elif mot == "handheld":
                v_steps.append(f"fps=30,zoompan=z='1.06':d=1:x='iw/2-(iw/zoom/2)+18*sin(on*0.09)':y='ih/2-(ih/zoom/2)+14*cos(on*0.07)':s={tw}x{th}:fps=30,setsar=1")

            ov_raw = str(ed.get("overlay_text") or "").strip()
            if ov_raw:
                wrapped_lines: List[str] = []
                for raw_ln in ov_raw.splitlines():
                    s_ln = raw_ln.strip()
                    if s_ln:
                        wrapped_lines.append(textwrap.fill(s_ln, width=26))
                ov_file = edit_tmp_dir / "overlay_text.txt"
                ov_file.write_text("\n".join(wrapped_lines) or ov_raw, encoding="utf-8")
                ov_file_esc = str(ov_file).replace("\\", "/").replace(":", "\\:")
                font_esc = _find_drawtext_font()
                raw_fsize = int(ed.get("overlay_size") or 58)
                fsize = max(20, int(round(raw_fsize * (tw / 1080.0))))
                pos = ed.get("overlay_pos", "top")
                ox_def, oy_def = OVERLAY_POS_XY.get(pos, (50.0, 14.0))
                ox_ratio = max(0.08, min(0.92, float(ed.get("overlay_x", ox_def)) / 100.0))
                oy_ratio = max(0.06, min(0.92, float(ed.get("overlay_y", oy_def)) / 100.0))
                style = ed.get("overlay_style", "shadow")
                dt_parts = []
                if font_esc:
                    dt_parts.append(f"fontfile='{font_esc}'")
                dt_parts += [
                    f"textfile='{ov_file_esc}'",
                    "expansion=none",
                    f"fontsize={fsize}",
                    "fontcolor=white",
                    f"x='max(16,min(w-text_w-16,w*{ox_ratio:.4f}-text_w/2))'",
                    f"y='max(16,min(h-text_h-16,h*{oy_ratio:.4f}-text_h/2))'",
                ]
                if style == "pill":
                    dt_parts += ["box=1", "boxcolor=black@0.72", "boxborderw=18"]
                elif style == "coral":
                    dt_parts += ["box=1", "boxcolor=#FF5D3B@0.92", "boxborderw=18"]
                else:
                    dt_parts += ["borderw=4", "bordercolor=black@0.85", "shadowx=2", "shadowy=3", "shadowcolor=black@0.65"]

                ov_s = float(ed.get("overlay_start") or 0.0)
                ov_e = ed.get("overlay_end")
                if ov_e is not None and float(ov_e) > ov_s:
                    dt_parts.append(f"enable='between(t,{ov_s:.2f},{float(ov_e):.2f})'")
                elif ov_s > 0.05:
                    dt_parts.append(f"enable='gte(t,{ov_s:.2f})'")
                v_steps.append("drawtext=" + ":".join(dt_parts))

            if ed["fade_in"]:
                v_post_steps.append("fade=t=in:st=0:d=0.45")
            if ed["fade_out"] and effective_dur > 0.7:
                v_post_steps.append(f"fade=t=out:st={max(0.0, effective_dur - 0.55):.2f}:d=0.55")
            v_post_steps.append("fps=30,setsar=1,format=yuv420p")

        # Build base voice audio chain (without static gain; timed/static gain applied per pass below)
        voice_vol = float(ed["voice_volume"])
        voice_gain = _level_ratio_to_gain(voice_vol)
        a0_steps: List[str] = ["aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo"]
        if t_start > 0.01 or t_end < raw_dur - 0.05:
            a0_steps.append(f"atrim=start={t_start:.3f}:end={t_end:.3f},asetpts=PTS-STARTPTS")
        v_fx = str(ed.get("voice_effect") or ("clean" if ed.get("voice_eq") == "clean" else "none"))
        if v_fx == "rabbit":
            a0_steps.append("asetrate=44100*1.32,aresample=44100,atempo=0.7576")
        elif v_fx == "deep":
            a0_steps.append("asetrate=44100*0.84,aresample=44100,atempo=1.1905")
        elif v_fx == "clean":
            a0_steps.append("highpass=f=85,equalizer=f=3000:t=q:w=1.2:g=2.5")
        if abs(speed - 1.0) > 0.01:
            a0_steps.append(_atempo_chain(speed))

        def _run_ffmpeg_pass(use_normalize: bool) -> subprocess.CompletedProcess:
            bgm_steps_audio_only: List[str] = []
            filter_parts: List[str] = []
            comp = 2.0 if (effective_music is not None and not use_normalize) else 1.0
            v_cue_targets, m_cue_targets = _resolve_audio_cues(audio_cues, effective_dur, gain_mult=comp)

            v_chain = list(a0_steps)
            v_base_gain = voice_gain * comp
            if v_cue_targets:
                v_env = _build_audio_envelope_expr(v_base_gain, v_cue_targets)
                v_chain.append(f"volume={v_env}:eval=frame")
            elif abs(v_base_gain - 1.0) > 0.005:
                v_chain.append(f"volume={v_base_gain:.4f}")
            if ed["fade_in"]:
                v_chain.append("afade=t=in:st=0:d=0.45")
            if ed["fade_out"] and effective_dur > 0.7 and not effective_music:
                v_chain.append(f"afade=t=out:st={max(0.0, effective_dur - 0.55):.2f}:d=0.55")
            filter_parts.append(f"[0:a]{','.join(v_chain)}[voice]")

            if effective_music is not None:
                m_fade = min(float(ed["music_fade_out"]), max(0.0, effective_dur * 0.45))
                music_gain = _level_ratio_to_gain(music_vol)
                bgm_gain = music_gain * comp
                bgm_steps_audio_only = [
                    "aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo",
                    f"atrim=0:{effective_dur:.3f},asetpts=PTS-STARTPTS",
                ]
                if m_cue_targets:
                    m_env = _build_audio_envelope_expr(bgm_gain, m_cue_targets)
                    bgm_steps_audio_only.append(f"volume={m_env}:eval=frame")
                else:
                    bgm_steps_audio_only.append(f"volume={bgm_gain:.4f}")
                if ed["fade_in"]:
                    bgm_steps_audio_only.append("afade=t=in:st=0:d=0.45")
                if m_fade > 0.05 and effective_dur > m_fade:
                    bgm_steps_audio_only.append(f"afade=t=out:st={max(0.0, effective_dur - m_fade):.2f}:d={m_fade:.2f}")
                filter_parts.append(f"[1:a]{','.join(bgm_steps_audio_only)}[bgm]")

                if use_normalize:
                    mix_node = "[voice][bgm]amix=inputs=2:duration=first:dropout_transition=0:normalize=0"
                else:
                    mix_node = "[voice][bgm]amix=inputs=2:duration=first:dropout_transition=0"

                if ed["fade_out"] and effective_dur > 0.7:
                    filter_parts.append(
                        f"{mix_node}[amixed];[amixed]afade=t=out:st={max(0.0, effective_dur - 0.55):.2f}:d=0.55,alimiter=limit=0.96:attack=5:release=50[aout]"
                    )
                else:
                    filter_parts.append(f"{mix_node},alimiter=limit=0.96:attack=5:release=50[aout]")
            else:
                filter_parts.append("[voice]alimiter=limit=0.96:attack=5:release=50[aout]")

            # Fast single-pass audio remux when no visual filters are needed (instant -c:v copy, no WAV intermediate)
            if not need_visual:
                fast_cmd: List[str] = [ffmpeg_exe, "-y", "-i", str(raw_video_path)]
                if effective_music is not None:
                    fast_cmd += ["-stream_loop", "-1", "-i", str(effective_music)]
                fast_cmd += [
                    "-filter_complex", ";".join(filter_parts),
                    "-map", "0:v:0",
                    "-map", "[aout]",
                    "-c:v", "copy",
                    "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
                    "-t", f"{effective_dur:.3f}",
                    "-shortest",
                    "-movflags", "+faststart",
                    str(tmp_out),
                ]
                return _run_ffmpeg_with_progress(
                    fast_cmd,
                    expected_dur=effective_dur,
                    start_pct=progress_range[0],
                    end_pct=progress_range[1],
                    episode_id=episode_id,
                    stage_label="Mixing final audio...",
                    timeout_sec=_ffmpeg_timeout_sec(),
                )

            # When visual edits ARE present, isolate audio mix first so -stream_loop -1 cannot disturb video frames
            mixed_wav = edit_tmp_dir / "mixed_audio.wav"
            aud_cmd: List[str] = [ffmpeg_exe, "-y", "-i", str(raw_video_path)]
            if effective_music is not None:
                aud_cmd += ["-stream_loop", "-1", "-i", str(effective_music)]
            aud_cmd += [
                "-filter_complex", ";".join(filter_parts),
                "-map", "[aout]",
                "-vn",
                "-c:a", "pcm_s16le",
                "-ar", "44100",
                "-ac", "2",
                "-t", f"{effective_dur:.3f}",
                str(mixed_wav),
            ]
            aud_proc = _run_ffmpeg_with_progress(
                aud_cmd,
                expected_dur=effective_dur,
                start_pct=progress_range[0],
                end_pct=min(progress_range[1], progress_range[0] + 4),
                episode_id=episode_id,
                stage_label="Mixing final audio...",
                timeout_sec=_ffmpeg_timeout_sec(),
            )
            if aud_proc.returncode != 0:
                return aud_proc

            vid_cmd: List[str] = [ffmpeg_exe, "-y", "-i", str(raw_video_path), "-i", str(mixed_wav)]
            pre_vf = ",".join(v_steps) if v_steps else "setsar=1"
            post_vf = "," + ",".join(v_post_steps) if v_post_steps else ""
            if logo_path is not None:
                vid_cmd += ["-i", str(logo_path)]
                lw = max(32, (int(round(tw * (float(ed.get("logo_size") or 16.0) / 100.0))) // 2) * 2)
                lop = max(0.15, min(1.0, float(ed.get("logo_opacity") or 0.88)))
                lx, ly = _logo_overlay_coords(
                    str(ed.get("logo_pos") or "top-right"),
                    tw,
                    th,
                    ed.get("logo_x"),
                    ed.get("logo_y"),
                )
                v_graph = (
                    f"[0:v]{pre_vf}[vmain];"
                    f"[2:v]scale={lw}:-1:flags=lanczos,format=rgba,colorchannelmixer=aa={lop:.2f}[logo];"
                    f"[vmain][logo]overlay={lx}:{ly}:eof_action=repeat{post_vf}[vout]"
                )
            else:
                all_vf = ",".join(v_steps + v_post_steps) or "setsar=1"
                v_graph = f"[0:v]{all_vf}[vout]"

            base_vid_dest = (edit_tmp_dir / "pre_fx_base.mp4") if want_impact_fx else tmp_out
            vid_end_pct = (
                progress_range[0] + max(5, int((progress_range[1] - progress_range[0]) * 0.55))
                if want_impact_fx
                else progress_range[1]
            )
            vid_cmd += [
                "-filter_complex", v_graph,
                "-map", "[vout]",
                "-map", "1:a:0",
                "-c:v", "libx264", *_ffmpeg_encode_flags("fast"), *_ffmpeg_quality_flags("18"), "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
                "-t", f"{effective_dur:.3f}",
                "-shortest",
                "-movflags", "+faststart",
                str(base_vid_dest),
            ]
            vid_proc = _run_ffmpeg_with_progress(
                vid_cmd,
                expected_dur=effective_dur,
                start_pct=min(progress_range[1], progress_range[0] + 5),
                end_pct=vid_end_pct,
                episode_id=episode_id,
                stage_label="Preparing video base..." if want_impact_fx else "Finalizing video...",
                timeout_sec=_ffmpeg_timeout_sec(),
            )
            if vid_proc.returncode != 0 or not want_impact_fx:
                return vid_proc

            return _apply_impact_shatter_fx(
                ffmpeg_exe=ffmpeg_exe,
                base_video_path=base_vid_dest,
                mixed_wav_path=mixed_wav,
                output_tmp_path=tmp_out,
                edits=ed,
                total_dur=effective_dur,
                tw=tw,
                th=th,
                work_dir=edit_tmp_dir,
                episode_id=episode_id,
                progress_range=(vid_end_pct, progress_range[1]),
            )

        proc = _run_ffmpeg_pass(use_normalize=True)
        if proc.returncode != 0 and "normalize" in (proc.stderr or "").lower():
            proc = _run_ffmpeg_pass(use_normalize=False)
        if proc.returncode != 0 or not _is_valid_mp4(ffmpeg_exe, tmp_out, min_dur=0.5):
            err_tail = (proc.stderr or proc.stdout)[-400:] if proc.returncode != 0 else "Rendered MP4 failed stream/duration validation."
            if tmp_out.exists():
                tmp_out.unlink(missing_ok=True)
            raise RuntimeError(f"FFmpeg video/audio edit failed: {err_tail}")

        _safe_replace_file(tmp_out, output_file)


def _assemble_with_ffmpeg(
    ffmpeg_exe: str,
    usable_scenes: List[Tuple[int, Dict[str, Any]]],
    output_file: Path,
    music_path: Optional[Path] = None,
    music_vol: float = 0.22,
    raw_cache_file: Optional[Path] = None,
    edits: Optional[Dict[str, Any]] = None,
    episode_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    scene_summary: List[Dict[str, Any]] = []
    total_scenes = max(1, len(usable_scenes))

    with tempfile.TemporaryDirectory(prefix="pegboard_asm_") as tmpdir:
        tmp = Path(tmpdir)
        segment_paths: List[Path] = []
        asm_w, asm_h = _aspect_dimensions("9:16")
        vf_base = f"scale={asm_w}:{asm_h}:force_original_aspect_ratio=increase,crop={asm_w}:{asm_h},fps=30,setsar=1,format=yuv420p"

        for idx, (s_num, assets) in enumerate(usable_scenes, start=1):
            scene_start_pct = max(1, 1 + int(((idx - 1) / total_scenes) * 83))
            scene_end_pct = max(scene_start_pct + 1, 1 + int((idx / total_scenes) * 83))
            scene_label = f"Scene {idx}/{total_scenes} ({assets.get('scene') or f'Scene {s_num}'})"
            if episode_id:
                _set_assembly_progress(
                    episode_id,
                    stage=scene_label,
                    scene_index=idx,
                    scenes_total=total_scenes,
                    pct=scene_start_pct,
                )
            seg_path = tmp / f"scene_{s_num:02d}.mp4"
            voice_path = assets.get("voice")
            video_path = assets.get("video")
            image_path = assets.get("image")

            voice_dur = _probe_duration_ffmpeg(ffmpeg_exe, voice_path, 4.0) if voice_path else 0.0
            vid_dur = _probe_duration_ffmpeg(ffmpeg_exe, video_path, 4.0) if video_path else 0.0
            target_dur = max(voice_dur + 0.18, 2.5) if voice_path else (vid_dur if video_path else 4.0)

            cmd: List[str] = [ffmpeg_exe, "-y"]
            motion_strategy = "normal"

            if video_path is not None and image_path is not None and vid_dur >= 0.75 and target_dur > vid_dur * 1.55:
                # Smooth slow-mo on the video clip, then crossfade cleanly into animated Ken Burns image zoom
                motion_strategy = "video+kenburns"
                fade_dur = min(0.35, max(0.15, vid_dur * 0.25))
                slow_ratio = min(1.38, (target_dur * 0.65) / max(vid_dur, 0.5))
                part1_dur = max(fade_dur + 0.25, min(vid_dur * slow_ratio, max(vid_dur, target_dur * 0.62)))
                part2_dur = max(1.2, (target_dur - part1_dur) + fade_dur)
                part2_frames = max(30, int(math.ceil(part2_dur * 30)))
                xfade_offset = max(0.25, part1_dur - fade_dur)

                cmd += ["-i", str(video_path), "-i", str(image_path)]
                audio_idx = 2
                if voice_path is not None:
                    cmd += ["-i", str(voice_path)]
                else:
                    cmd += ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"]

                kb_w, kb_h = (asm_w, asm_h) if _is_low_mem_env() else (1080, 1920)
                filter_complex = (
                    f"[0:v]setpts={slow_ratio:.4f}*(PTS-STARTPTS),{vf_base},settb=AVTB[v1];"
                    f"[1:v]scale={kb_w}:{kb_h}:force_original_aspect_ratio=increase,crop={kb_w}:{kb_h},"
                    f"zoompan=z='min(zoom+0.0012,1.14)':d={part2_frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={asm_w}x{asm_h}:fps=30,"
                    f"setsar=1,format=yuv420p,settb=AVTB[v2];"
                    f"[v1][v2]xfade=transition=fade:duration={fade_dur:.2f}:offset={xfade_offset:.3f},setpts=PTS-STARTPTS,format=yuv420p[vout];"
                    f"[{audio_idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:st=0:d=0.015,apad[aout]"
                )
                cmd += [
                    "-filter_complex", filter_complex,
                    "-map", "[vout]",
                    "-map", "[aout]",
                ]
            elif video_path is not None and target_dur > vid_dur * 1.55 and vid_dur <= 6.5:
                # No image available & clip <= 6.5s: seamless forward+reverse boomerang loop (safe RAM bound)
                motion_strategy = "boomerang"
                loop_dur = max(vid_dur * 2.0, 0.5)
                pts_scale = target_dur / loop_dur
                cmd += ["-i", str(video_path)]
                if voice_path is not None:
                    cmd += ["-i", str(voice_path)]
                else:
                    cmd += ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"]

                filter_complex = (
                    f"[0:v]{vf_base},split[vf][vr];"
                    f"[vr]reverse[vrev];"
                    f"[vf][vrev]concat=n=2:v=1:a=0,setpts={pts_scale:.4f}*PTS,fps=30,format=yuv420p[vout];"
                    f"[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:st=0:d=0.015,apad[aout]"
                )
                cmd += [
                    "-filter_complex", filter_complex,
                    "-map", "[vout]",
                    "-map", "[aout]",
                ]
            elif video_path is not None:
                # Trim if longer, smooth slow-mo if within 1.55x, or loop cleanly if >6.5s clip needs extension
                if target_dur > vid_dur * 1.55:
                    motion_strategy = "loop-sync"
                    cmd += ["-stream_loop", "-1", "-i", str(video_path)]
                    vf = vf_base
                elif target_dur > vid_dur + 0.05:
                    motion_strategy = "slowmo"
                    pts_scale = target_dur / max(vid_dur, 0.5)
                    vf = f"setpts={pts_scale:.4f}*(PTS-STARTPTS),{vf_base}"
                    cmd += ["-i", str(video_path)]
                else:
                    vf = vf_base
                    cmd += ["-i", str(video_path)]
                if voice_path is not None:
                    cmd += ["-i", str(voice_path)]
                else:
                    cmd += ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"]
                cmd += [
                    "-vf", vf,
                    "-af", "aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:st=0:d=0.015,apad",
                    "-map", "0:v:0", "-map", "1:a:0",
                ]
            else:
                # Image-only scene: 2x supersampled Ken Burns push-in (eliminates integer-rounding shimmer)
                motion_strategy = "kenburns"
                total_frames = max(30, int(math.ceil(target_dur * 30)))
                cmd += ["-i", str(image_path)]
                if voice_path is not None:
                    cmd += ["-i", str(voice_path)]
                else:
                    cmd += ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"]
                kb_w, kb_h = (asm_w, asm_h) if _is_low_mem_env() else (1080, 1920)
                vf = (
                    f"scale={kb_w}:{kb_h}:force_original_aspect_ratio=increase,crop={kb_w}:{kb_h},"
                    f"zoompan=z='min(zoom+0.0012,1.14)':d={total_frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={asm_w}x{asm_h}:fps=30,"
                    f"setsar=1,format=yuv420p"
                )
                cmd += [
                    "-vf", vf,
                    "-af", "aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:st=0:d=0.015,apad",
                    "-map", "0:v:0", "-map", "1:a:0",
                ]

            cmd += [
                "-t", f"{target_dur:.3f}",
                "-c:v", "libx264",
                *_ffmpeg_encode_flags("veryfast"),
                "-crf", "17",
                "-pix_fmt", "yuv420p",
                "-c:a", "aac",
                "-b:a", "192k",
                "-ar", "44100",
                "-ac", "2",
                str(seg_path),
            ]

            proc = _run_ffmpeg_with_progress(
                cmd,
                expected_dur=target_dur,
                start_pct=scene_start_pct,
                end_pct=scene_end_pct,
                episode_id=episode_id,
                stage_label=scene_label,
                timeout_sec=_ffmpeg_timeout_sec(),
            )
            if proc.returncode != 0:
                raise RuntimeError(
                    f"FFmpeg scene {s_num} failed: {(proc.stderr or proc.stdout)[-400:]}"
                )

            segment_paths.append(seg_path)
            scene_summary.append({
                "scene_number": s_num,
                "scene": assets["scene"],
                "visual": video_path.name if video_path is not None else image_path.name,
                "voice": voice_path.name if voice_path is not None else None,
                "duration_sec": round(target_dur, 2),
                "motion_strategy": motion_strategy,
            })

        if episode_id:
            _set_assembly_progress(episode_id, stage="Joining encoded scenes...", pct=85)

        concat_file = tmp / "concat.txt"
        concat_lines = [f"file '{str(p).replace(chr(39), chr(39) + chr(92) + chr(39) + chr(39))}'" for p in segment_paths]
        concat_file.write_text("\n".join(concat_lines), encoding="utf-8")

        joined_tmp = tmp / "joined_raw.mp4"
        concat_copy_cmd = [
            ffmpeg_exe, "-y", "-f", "concat", "-safe", "0", "-i", str(concat_file),
            "-c", "copy",
            "-movflags", "+faststart",
            str(joined_tmp),
        ]
        proc = subprocess.run(concat_copy_cmd, capture_output=True, text=True, timeout=_ffmpeg_timeout_sec())
        if proc.returncode != 0 or not _is_valid_mp4(ffmpeg_exe, joined_tmp, min_dur=0.5):
            concat_reencode_cmd = [
                ffmpeg_exe, "-y", "-f", "concat", "-safe", "0", "-i", str(concat_file),
                "-c:v", "libx264", *_ffmpeg_encode_flags("veryfast"), "-crf", "17", "-profile:v", "high", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
                "-movflags", "+faststart",
                str(joined_tmp),
            ]
            proc = subprocess.run(concat_reencode_cmd, capture_output=True, text=True, timeout=_ffmpeg_timeout_sec())
            if proc.returncode != 0:
                raise RuntimeError(f"FFmpeg concat failed: {(proc.stderr or proc.stdout)[-400:]}")

        raw_source = joined_tmp
        if raw_cache_file is not None:
            raw_tmp = raw_cache_file.with_name(f".{raw_cache_file.stem}.tmp_{int(time.time() * 1000)}.mp4")
            shutil.copy2(str(joined_tmp), str(raw_tmp))
            _safe_replace_file(raw_tmp, raw_cache_file)
            raw_source = raw_cache_file

        if episode_id:
            _set_assembly_progress(episode_id, stage="Finalizing audio & edits...", pct=89)

        _apply_edits_and_music_ffmpeg(
            ffmpeg_exe,
            raw_source,
            music_path,
            music_vol,
            edits,
            output_file,
            episode_id=episode_id,
            progress_range=(89, 99),
        )

    return scene_summary


def save_episode_video_edits(episode_id: str, raw_edits: Dict[str, Any]) -> Dict[str, Any]:
    with DATA_LOCK:
        existing = _read_episode_video_edits(episode_id)
        merged = dict(existing)
        if isinstance(raw_edits, dict):
            merged.update(raw_edits)
        edits = _normalize_video_edits(merged)
        ep_path = _find_episode_dir(episode_id)
        episodes = read_json(EPISODES_FILE, [])
        if isinstance(episodes, list):
            for ep in episodes:
                if ep.get("id") == episode_id:
                    ep["video_edits"] = edits
                    if ep_path:
                        write_json_atomic(ep_path / "meta.json", ep)
                    break
            write_json_atomic(EPISODES_FILE, episodes)
        return edits


def apply_episode_video_edits(
    episode_id: str,
    raw_edits: Optional[Dict[str, Any]] = None,
    track_progress: bool = False,
) -> Dict[str, Any]:
    """Save optional video/audio edits and re-render final_render.mp4 cleanly."""
    with _get_episode_render_lock(episode_id):
        if raw_edits is not None:
            edits = save_episode_video_edits(episode_id, raw_edits)
        else:
            edits = _read_episode_video_edits(episode_id)

        ep_path = _find_episode_dir(episode_id)
        if not ep_path:
            return {"status": "error", "message": f"Episode directory for {episode_id} not found"}

        raw_cache_file = ep_path / "raw_no_music.mp4"
        output_file = ep_path / "final_render.mp4"
        ffmpeg_exe = _find_ffmpeg_exe()
        music_path, music_vol = _find_episode_music(episode_id)

        if ffmpeg_exe and not _is_valid_mp4(ffmpeg_exe, raw_cache_file, min_dur=0.4) and _is_valid_mp4(ffmpeg_exe, output_file, min_dur=0.4):
            try:
                tmp_seed = raw_cache_file.with_name(f".seed_{int(time.time() * 1000)}.mp4")
                shutil.copy2(str(output_file), str(tmp_seed))
                _safe_replace_file(tmp_seed, raw_cache_file)
            except Exception:
                pass

        if ffmpeg_exe and _is_valid_mp4(ffmpeg_exe, raw_cache_file, min_dur=0.4):
            try:
                _apply_edits_and_music_ffmpeg(
                    ffmpeg_exe,
                    raw_cache_file,
                    music_path,
                    music_vol,
                    edits,
                    output_file,
                    episode_id=episode_id if track_progress else None,
                    progress_range=(4, 99),
                )
                output_rel = str(output_file.relative_to(BASE_DIR)).replace("\\", "/")
                _update_episode_render_state(episode_id, output_rel)
                music_note = f"{music_path.name} @ {round(music_vol * 100)}%" if music_path else "Voice only (no BGM)"
                return {
                    "status": "ready",
                    "message": f"Applied video/audio edits · {music_note}",
                    "output_file": output_rel,
                    "output_version": int(output_file.stat().st_mtime * 1000),
                    "raw_video_file": str(raw_cache_file.relative_to(BASE_DIR)).replace("\\", "/") if raw_cache_file.exists() else None,
                    "raw_video_version": int(raw_cache_file.stat().st_mtime * 1000) if raw_cache_file.exists() else None,
                    "music_used": music_path.name if music_path else None,
                    "music_volume": music_vol,
                    "video_edits": edits,
                    "engine": "ffmpeg-studio-edit",
                }
            except Exception as e:
                return {"status": "error", "message": f"Edit render failed: {str(e)}", "error_detail": str(e)}

        if raw_cache_file.exists():
            raw_cache_file.unlink(missing_ok=True)
        return assemble_episode_video(episode_id)


def remix_episode_music(episode_id: str) -> Dict[str, Any]:
    """Re-apply active music track/volume + edits onto final_render.mp4 cleanly."""
    with _get_episode_render_lock(episode_id):
        ep_path = _find_episode_dir(episode_id)
        if not ep_path:
            return {"status": "error", "message": f"Episode directory for {episode_id} not found"}

        raw_cache_file = ep_path / "raw_no_music.mp4"
        output_file = ep_path / "final_render.mp4"
        ffmpeg_exe = _find_ffmpeg_exe()
        music_path, music_vol = _find_episode_music(episode_id)
        edits = _read_episode_video_edits(episode_id)

        if ffmpeg_exe and not _is_valid_mp4(ffmpeg_exe, raw_cache_file, min_dur=0.4) and _is_valid_mp4(ffmpeg_exe, output_file, min_dur=0.4):
            try:
                tmp_seed = raw_cache_file.with_name(f".seed_{int(time.time() * 1000)}.mp4")
                shutil.copy2(str(output_file), str(tmp_seed))
                _safe_replace_file(tmp_seed, raw_cache_file)
            except Exception:
                pass

        if ffmpeg_exe and _is_valid_mp4(ffmpeg_exe, raw_cache_file, min_dur=0.4):
            try:
                _apply_edits_and_music_ffmpeg(ffmpeg_exe, raw_cache_file, music_path, music_vol, edits, output_file)
                output_rel = str(output_file.relative_to(BASE_DIR)).replace("\\", "/")
                _update_episode_render_state(episode_id, output_rel)
                msg = f"Updated video mix: {music_path.name} at {round(music_vol * 100)}%" if music_path else "Removed backing music from final_render.mp4"
                return {
                    "status": "ready",
                    "message": msg,
                    "output_file": output_rel,
                    "output_version": int(output_file.stat().st_mtime * 1000),
                    "raw_video_file": str(raw_cache_file.relative_to(BASE_DIR)).replace("\\", "/") if raw_cache_file.exists() else None,
                    "raw_video_version": int(raw_cache_file.stat().st_mtime * 1000) if raw_cache_file.exists() else None,
                    "music_used": music_path.name if music_path else None,
                    "music_volume": music_vol,
                    "video_edits": edits,
                    "engine": "ffmpeg-fast-remix",
                }
            except Exception as e:
                return {"status": "error", "message": f"Music remix failed: {str(e)}", "error_detail": str(e)}

        if raw_cache_file.exists():
            raw_cache_file.unlink(missing_ok=True)
        return assemble_episode_video(episode_id)


def assemble_episode_video(episode_id: str) -> Dict[str, Any]:
    with _get_episode_render_lock(episode_id):
        return _assemble_episode_video_locked(episode_id)


def _assemble_episode_video_locked(episode_id: str) -> Dict[str, Any]:
    ep_path = _find_episode_dir(episode_id)
    if not ep_path:
        return {"status": "error", "message": f"Episode directory for {episode_id} not found"}

    # If this episode belongs to Story Studio (full narration + ordered images), use the Story Studio builder
    if (ep_path / "story_config.json").exists():
        media_dir_chk = ep_path / "media"
        per_scene_chk = _collect_scene_assets(episode_id, media_dir_chk)
        has_scene_voice = any(a.get("voice") is not None and s > 1 for s, a in per_scene_chk)
        if not has_scene_voice:
            from app.services import story_studio_service

            res = story_studio_service.build_story_video_for_episode(episode_id)
            return {
                "status": "ready",
                "message": res.get("message") or "Rebuilt Story Studio video!",
                "output_file": res.get("output_file"),
                "output_version": int((ep_path / "final_render.mp4").stat().st_mtime * 1000) if (ep_path / "final_render.mp4").exists() else None,
                "engine": "story-studio",
            }

    media_dir = ep_path / "media"
    output_file = ep_path / "final_render.mp4"
    ordered_scenes = _collect_scene_assets(episode_id, media_dir)

    usable_scenes = [
        (s_num, assets)
        for s_num, assets in ordered_scenes
        if assets.get("video") is not None or assets.get("image") is not None
    ]
    music_path, music_vol = _find_episode_music(episode_id)
    edits = _read_episode_video_edits(episode_id)
    ffmpeg_exe = _find_ffmpeg_exe()
    raw_cache_file = ep_path / "raw_no_music.mp4"

    if not usable_scenes:
        if ffmpeg_exe and not _is_valid_mp4(ffmpeg_exe, raw_cache_file, min_dur=0.4) and _is_valid_mp4(ffmpeg_exe, output_file, min_dur=0.4):
            try:
                tmp_seed = raw_cache_file.with_name(f".seed_{int(time.time() * 1000)}.mp4")
                shutil.copy2(str(output_file), str(tmp_seed))
                _safe_replace_file(tmp_seed, raw_cache_file)
            except Exception:
                pass

        if ffmpeg_exe and _is_valid_mp4(ffmpeg_exe, raw_cache_file, min_dur=0.4):
            try:
                _apply_edits_and_music_ffmpeg(
                    ffmpeg_exe,
                    raw_cache_file,
                    music_path,
                    music_vol,
                    edits,
                    output_file,
                    episode_id=episode_id,
                    progress_range=(10, 98),
                )
                output_rel = str(output_file.relative_to(BASE_DIR)).replace("\\", "/")
                _update_episode_render_state(episode_id, output_rel)
                return {
                    "status": "ready",
                    "message": "Re-rendered direct-edit video cleanly",
                    "output_file": output_rel,
                    "output_version": int(output_file.stat().st_mtime * 1000) if output_file.exists() else None,
                    "scenes_assembled": 1,
                    "engine": "ffmpeg-direct-edit",
                    "music_used": music_path.name if music_path else None,
                    "music_volume": music_vol,
                }
            except Exception as e:
                return {"status": "error", "message": f"FFmpeg rebuild failed: {str(e)}", "error_detail": str(e)}
        ep_meta = read_json(ep_path / "meta.json", {})
        if isinstance(ep_meta, dict) and ep_meta.get("direct_edit"):
            return {
                "status": "error",
                "message": "Video source clip is missing (server restarted on ephemeral storage). Upload or retry auto-fetch in the editor.",
            }
        return {
            "status": "pending_media",
            "message": "No fulfilled video clips or images found yet. Upload scene visuals first."
        }
    if ffmpeg_exe:
        try:
            raw_cache_file = ep_path / "raw_no_music.mp4"
            scene_summary = _assemble_with_ffmpeg(
                ffmpeg_exe,
                usable_scenes,
                output_file,
                music_path=music_path,
                music_vol=music_vol,
                raw_cache_file=raw_cache_file,
                edits=edits,
                episode_id=episode_id,
            )
            output_rel = str(output_file.relative_to(BASE_DIR)).replace("\\", "/")
            _update_episode_render_state(episode_id, output_rel)
            music_msg = f" + music mix ({music_path.name} @ {round(music_vol * 100)}%)" if music_path else ""
            return {
                "status": "ready",
                "message": f"Assembled {len(scene_summary)} scene(s){music_msg} (smooth motion sync)",
                "output_file": output_rel,
                "output_version": int(output_file.stat().st_mtime * 1000) if output_file.exists() else None,
                "scenes_assembled": len(scene_summary),
                "scene_details": scene_summary,
                "engine": "ffmpeg",
                "music_used": music_path.name if music_path else None,
                "music_volume": music_vol,
            }
        except Exception as e:
            return {
                "status": "error",
                "message": f"FFmpeg assembly failed: {str(e)}",
                "error_detail": str(e),
            }

    # MoviePy fallback
    opened_clips = []
    scene_clips = []
    scene_summary = []

    try:
        mp = _load_moviepy()
        is_v2 = mp["v2"]
        VideoFileClip = mp["VideoFileClip"]
        ImageClip = mp["ImageClip"]
        AudioFileClip = mp["AudioFileClip"]
        concatenate_videoclips = mp["concatenate_videoclips"]

        for s_num, assets in usable_scenes:
            audio_clip = None
            audio_dur = 0.0
            if assets.get("voice") is not None:
                audio_clip = AudioFileClip(str(assets["voice"]))
                opened_clips.append(audio_clip)
                audio_dur = float(getattr(audio_clip, "duration", 0.0) or 0.0)

            target_dur = max(audio_dur + 0.18, 2.5) if audio_clip else 4.0

            if assets.get("video") is not None:
                raw_vid = VideoFileClip(str(assets["video"]))
                opened_clips.append(raw_vid)
                visual = _without_audio(_fit_vertical_1080x1920(raw_vid, is_v2), is_v2)
                vid_dur = float(getattr(raw_vid, "duration", 0.0) or target_dur)

                if audio_clip:
                    if vid_dur > target_dur + 0.05:
                        visual = _subclip(visual, 0, target_dur, is_v2)
                    elif vid_dur + 0.05 < target_dur:
                        if assets.get("image") is not None:
                            img_clip = _set_duration(
                                _fit_vertical_1080x1920(ImageClip(str(assets["image"])), is_v2),
                                target_dur - vid_dur,
                                is_v2,
                            )
                            opened_clips.append(img_clip)
                            visual = concatenate_videoclips([visual, img_clip], method="compose")
                            opened_clips.append(visual)
                        else:
                            loops = max(1, int(math.ceil(target_dur / max(vid_dur, 0.5))))
                            visual = concatenate_videoclips([visual] * loops, method="compose")
                            visual = _subclip(visual, 0, target_dur, is_v2)
                            opened_clips.append(visual)
                    visual = _set_duration(visual, target_dur, is_v2)
                else:
                    target_dur = vid_dur
            else:
                raw_img = ImageClip(str(assets["image"]))
                opened_clips.append(raw_img)
                visual = _set_duration(_fit_vertical_1080x1920(raw_img, is_v2), target_dur, is_v2)

            if audio_clip:
                visual = _set_audio(visual, audio_clip, is_v2)

            scene_clips.append(visual)
            scene_summary.append({
                "scene_number": s_num,
                "scene": assets["scene"],
                "visual": assets["video"].name if assets.get("video") else assets["image"].name,
                "voice": assets["voice"].name if assets.get("voice") else None,
                "duration_sec": round(target_dur, 2),
            })

        final_clip = concatenate_videoclips(scene_clips, method="compose")
        opened_clips.append(final_clip)

        if music_path and music_path.exists() and music_vol > 0.005:
            try:
                from moviepy import CompositeAudioClip, concatenate_audioclips
            except ImportError:
                from moviepy.editor import CompositeAudioClip, concatenate_audioclips
            bgm = AudioFileClip(str(music_path))
            opened_clips.append(bgm)
            vid_dur = float(getattr(final_clip, "duration", 0.0) or 0.0)
            bgm_dur = float(getattr(bgm, "duration", 0.0) or 0.0)
            music_gain = _level_ratio_to_gain(music_vol)
            if vid_dur > 0 and bgm_dur > 0:
                if bgm_dur < vid_dur:
                    loops = max(1, int(math.ceil(vid_dur / bgm_dur)))
                    bgm = concatenate_audioclips([bgm] * loops)
                    opened_clips.append(bgm)
                bgm = _subclip(bgm, 0, vid_dur, is_v2)
                bgm = bgm.with_volume_scaled(music_gain) if (is_v2 and hasattr(bgm, "with_volume_scaled")) else (bgm.volumex(music_gain) if hasattr(bgm, "volumex") else bgm)
                opened_clips.append(bgm)
                if getattr(final_clip, "audio", None) is not None:
                    mixed_audio = CompositeAudioClip([final_clip.audio, bgm])
                    opened_clips.append(mixed_audio)
                    final_clip = _set_audio(final_clip, mixed_audio, is_v2)
                else:
                    final_clip = _set_audio(final_clip, bgm, is_v2)

        tmp_mp_out = output_file.with_name(f".{output_file.stem}.tmp_{int(time.time() * 1000)}{output_file.suffix}")
        final_clip.write_videofile(
            str(tmp_mp_out),
            fps=30,
            codec="libx264",
            audio_codec="aac",
            threads=4,
            logger=None,
        )
        _safe_replace_file(tmp_mp_out, output_file)

        output_rel = str(output_file.relative_to(BASE_DIR)).replace("\\", "/")
        _update_episode_render_state(episode_id, output_rel)

        return {
            "status": "ready",
            "message": f"Assembled {len(scene_clips)} scene(s) into final_render.mp4",
            "output_file": output_rel,
            "scenes_assembled": len(scene_clips),
            "scene_details": scene_summary,
            "engine": "moviepy",
        }
    except ModuleNotFoundError:
        return {
            "status": "error",
            "message": "Video engine missing: install FFmpeg or MoviePy in your Python environment.",
            "error_detail": "Neither ffmpeg.exe nor Python package 'moviepy' was found. Run: pip install moviepy imageio-ffmpeg (or install FFmpeg on PATH), then retry Assemble.",
        }
    except Exception as e:
        return {
            "status": "error",
            "message": f"Assembly failed: {type(e).__name__} — {str(e)}",
            "error_detail": f"Processed {len(usable_scenes)} scene(s): {str(e)}",
        }
    finally:
        for c in reversed(opened_clips):
            try:
                c.close()
            except Exception:
                pass
