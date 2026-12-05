import re
import shutil
from pathlib import Path
from typing import List, Dict, Any, Optional

from app.services.json_store import DATA_LOCK, read_json, write_json_atomic

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / "data"
EPISODES_DIR = BASE_DIR / "episodes"
EPISODES_FILE = DATA_DIR / "episodes.json"
PROMPTS_FILE = DATA_DIR / "prompts.json"
PUBLISH_LOG_FILE = DATA_DIR / "publish_log.json"
EPISODE_COUNTER_FILE = DATA_DIR / "episode_counter.json"
TRENDS_FILE = DATA_DIR / "trends.json"


def _clean_orphan_episode_dirs(episode_id: str) -> None:
    if not EPISODES_DIR.exists():
        return
    for item in EPISODES_DIR.iterdir():
        if item.is_dir() and (item.name == episode_id or item.name.startswith(f"{episode_id}_")):
            shutil.rmtree(item, ignore_errors=True)


def allocate_next_episode_number() -> int:
    """Allocate strict monotonic episode numbers starting at 1 (even after published episodes are purged)."""
    with DATA_LOCK:
        episodes = read_json(EPISODES_FILE, [])
        if not isinstance(episodes, list):
            episodes = []
        max_existing = max([int(e.get("episode_number") or 0) for e in episodes], default=0)

        counter_data = read_json(EPISODE_COUNTER_FILE, None)
        last_counter = 0
        if isinstance(counter_data, dict):
            try:
                last_counter = int(counter_data.get("last_number") or 0)
            except (TypeError, ValueError):
                last_counter = 0

        next_num = max(last_counter, max_existing) + 1
        write_json_atomic(EPISODE_COUNTER_FILE, {"last_number": next_num})
        _clean_orphan_episode_dirs(f"ep_{next_num}")
        return next_num


def _locate_episode_dir(episode_id: str) -> Optional[Path]:
    if not EPISODES_DIR.exists():
        return None
    for item in EPISODES_DIR.iterdir():
        if item.is_dir() and (item.name == episode_id or item.name.startswith(f"{episode_id}_")):
            return item
    return None


def get_all_episodes(filter_stage: Optional[str] = None) -> List[Dict[str, Any]]:
    with DATA_LOCK:
        episodes = read_json(EPISODES_FILE, [])
        if not isinstance(episodes, list):
            episodes = []

    for ep in episodes:
        ep_dir = _locate_episode_dir(ep.get("id", ""))
        render_file = (ep_dir / "final_render.mp4") if ep_dir else None
        if render_file and render_file.exists():
            ep["output_file"] = str(render_file.relative_to(BASE_DIR)).replace("\\", "/")
            ep["output_version"] = int(render_file.stat().st_mtime * 1000)
        else:
            if ep_dir and str(ep.get("output_file") or "").startswith("episodes/"):
                ep["output_file"] = None
                ep["output_version"] = None
            elif not ep.get("output_file"):
                ep["output_file"] = None
                ep["output_version"] = None

    if filter_stage and filter_stage != "all":
        if filter_stage == "media-pending":
            episodes = [e for e in episodes if e.get("status") == "media-pending"]
        elif filter_stage == "in-assembly":
            episodes = [e for e in episodes if e.get("status") == "in-assembly"]
        elif filter_stage == "ready":
            episodes = [e for e in episodes if e.get("status") in ("ready", "scheduled", "published")]

    return episodes

def get_episode_by_id(episode_id: str) -> Optional[Dict[str, Any]]:
    episodes = get_all_episodes()
    for ep in episodes:
        if ep.get("id") == episode_id:
            return ep
    return None

def create_episode(data: Dict[str, Any]) -> Dict[str, Any]:
    with DATA_LOCK:
        episodes = get_all_episodes()
        new_num = allocate_next_episode_number()

        title = str(data.get("title") or "").strip() or f"Short Episode #{new_num}"
        slug = re.sub(r"[^a-zA-Z0-9]+", "-", title.lower()).strip("-") or "episode"
        ep_id = f"ep_{new_num}"

        initial_prompts = [
            {
                "id": f"q_{ep_id}_s1_img",
                "episode_id": ep_id,
                "episode_title": title,
                "scene": "Hook",
                "scene_number": 1,
                "badge_label": "Image (Gemini)",
                "target_tool": "Gemini",
                "model": "Gemini AI Studio (Imagen 3)",
                "type": "image",
                "status": "pending",
                "bar_color": "bg-[#1FB6A6]",
                "status_label": "Pending asset",
                "prompt_heading": "Gemini Image Prompt (9:16 Vertical)",
                "prompt_text": f"Cinematic 9:16 vertical shot, warm lighting, macro detail of {str(data.get('topic') or title).strip()}, studio setup.",
                "specs": ["Aspect: 9:16", "Style: Cinematic Warm", "Resolution: 1080x1920"],
                "expected_filename": f"{ep_id}_s1_img",
                "expected_format": ".png",
                "file_path": None,
                "fulfilled_file": None,
            },
            {
                "id": f"q_{ep_id}_s1_voice",
                "episode_id": ep_id,
                "episode_title": title,
                "scene": "Hook",
                "scene_number": 1,
                "badge_label": "Voice (TTS / Mic)",
                "target_tool": "TTS / Mic",
                "model": "Voiceover Stem",
                "type": "voice",
                "status": "pending",
                "bar_color": "bg-[#FFC53D]",
                "status_label": "Pending voice stem",
                "prompt_heading": "Spoken Voice Line (~5.0s target)",
                "prompt_text": '"Have you ever seen something so deceptively simple hold a universe of complexity?"\n\n[Delivery Cues: Calm, warm, ~140 WPM]',
                "specs": ["Voice: Warm Storyteller", "Est duration: 5.0s"],
                "expected_filename": f"{ep_id}_s1_voice",
                "expected_format": ".wav",
                "file_path": None,
                "fulfilled_file": None,
            },
        ]

        new_ep = {
            "id": ep_id,
            "episode_number": new_num,
            "title": title,
            "slug": slug,
            "topic": str(data.get("topic") or title).strip() or title,
            "angle": str(data.get("angle") or "Engaging hook with human-centric payoff").strip(),
            "status": "media-pending",
            "stage": "Prompts Generated",
            "progress": 0,
            "fulfilled_prompts": 0,
            "total_prompts": len(initial_prompts),
            "scheduled_date": data.get("scheduled_date", "Unscheduled"),
            "target_day": data.get("target_day", "TBD"),
            "score": data.get("score", 85),
            "target_duration": data.get("target_duration", "45s"),
            "script_status": "Draft Generated",
            "attention_required": False,
            "blocker_note": None,
            "youtube_url": None,
        }

        episodes.append(new_ep)
        write_json_atomic(EPISODES_FILE, episodes)

        folder_name = f"{ep_id}_{slug}"
        ep_path = EPISODES_DIR / folder_name
        (ep_path / "media").mkdir(parents=True, exist_ok=True)
        write_json_atomic(ep_path / "meta.json", new_ep)

        initial_script = f"""# {new_ep['title']} (Episode {new_num})
Topic: {new_ep['topic']}
Angle: {new_ep['angle']}
Target Duration: {new_ep['target_duration']}

## Hook
[ON SCREEN: Tight 9:16 vertical opening shot introducing {new_ep['topic']} under crisp studio lighting]
Voice: "Have you ever seen something so deceptively simple hold a universe of complexity?"
Delivery: [Curious, grounded, 0.5s pause]

## Scene 1 — The Build
[ON SCREEN: Dynamic vertical motion focusing on the key detail behind {new_ep['topic']}]
Voice: "Let's break down what's actually happening beneath the surface."
Delivery: [Calm, warm, ~140 WPM]

## Scene 2 — The Payoff
[ON SCREEN: High-contrast close-up reveal resolving the visual tension cleanly]
Voice: "Once you see that hidden rhythm, you can never unsee it."
Delivery: [0.5s pause before the turn]
"""
        (ep_path / "script.md").write_text(initial_script, encoding="utf-8")

        write_json_atomic(ep_path / "prompts.json", initial_prompts)

        all_prompts = read_json(PROMPTS_FILE, [])
        if not isinstance(all_prompts, list):
            all_prompts = []
        all_prompts.extend(initial_prompts)
        write_json_atomic(PROMPTS_FILE, all_prompts)

        return new_ep


def update_episode(episode_id: str, updates: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    with DATA_LOCK:
        episodes = get_all_episodes()
        target = None
        for ep in episodes:
            if ep.get("id") == episode_id:
                ep.update(updates)
                target = ep
                break

        if target:
            write_json_atomic(EPISODES_FILE, episodes)
            ep_dir = _locate_episode_dir(episode_id)
            if ep_dir:
                write_json_atomic(ep_dir / "meta.json", target)

        return target


def sync_all_pipeline_states() -> Dict[str, Any]:
    with DATA_LOCK:
        episodes = get_all_episodes()
        prompts = read_json(PROMPTS_FILE, [])
        if not isinstance(prompts, list):
            prompts = []

        synced_count = 0
        for ep in episodes:
            ep_id = ep.get("id", "")
            ep_prompts = [p for p in prompts if p.get("episode_id") == ep_id]
            fulfilled = sum(1 for p in ep_prompts if p.get("status") == "fulfilled")
            total = len(ep_prompts)
            progress = int((fulfilled / total) * 100) if total > 0 else 0

            ep["fulfilled_prompts"] = fulfilled
            ep["total_prompts"] = total
            ep["progress"] = progress

            if total > 0 and progress == 100 and ep.get("status") not in ("scheduled", "published"):
                ep["status"] = "in-assembly"
                if ep.get("stage") in ("Concept", "Scripted", "Prompts Generated", "Media Ready", "Idea & Hook Scored"):
                    ep["stage"] = "Ready for Assembly"
            elif ep.get("status") == "in-assembly" and progress < 100 and not ep.get("output_file"):
                ep["status"] = "media-pending"
                ep["stage"] = "Prompts Generated"

            ep_dir = _locate_episode_dir(ep_id)
            if ep_dir:
                write_json_atomic(ep_dir / "meta.json", ep)
            synced_count += 1

        write_json_atomic(EPISODES_FILE, episodes)
        return {"status": "success", "synced_episodes": synced_count}


def delete_episode(episode_id: str) -> bool:
    """Remove episode from data/episodes.json, data/prompts.json, and episodes/ directory."""
    with DATA_LOCK:
        episodes = get_all_episodes()
        remaining = [e for e in episodes if e.get("id") != episode_id]
        if len(remaining) == len(episodes):
            return False

        write_json_atomic(EPISODES_FILE, remaining)

        if PROMPTS_FILE.exists():
            prompts = read_json(PROMPTS_FILE, [])
            if isinstance(prompts, list):
                write_json_atomic(PROMPTS_FILE, [p for p in prompts if p.get("episode_id") != episode_id])

        ep_dir = _locate_episode_dir(episode_id)
        if ep_dir and ep_dir.exists():
            shutil.rmtree(ep_dir, ignore_errors=True)

        return True


def purge_published_episode_storage(episode_id: str) -> bool:
    """Delete local media files, scripts, prompts, and active card once published on YouTube."""
    return delete_episode(episode_id)


def reset_workspace_data() -> Dict[str, Any]:
    """Delete all episodes, media, prompts, trends & publish log while keeping credentials & voice.md."""
    with DATA_LOCK:
        if EPISODES_DIR.exists():
            for item in EPISODES_DIR.iterdir():
                if item.is_dir():
                    shutil.rmtree(item, ignore_errors=True)
                else:
                    try:
                        item.unlink()
                    except OSError:
                        pass
        EPISODES_DIR.mkdir(parents=True, exist_ok=True)
        DATA_DIR.mkdir(parents=True, exist_ok=True)

        write_json_atomic(EPISODES_FILE, [])
        write_json_atomic(PROMPTS_FILE, [])
        write_json_atomic(PUBLISH_LOG_FILE, [])
        write_json_atomic(EPISODE_COUNTER_FILE, {"last_number": 0})
        write_json_atomic(
            TRENDS_FILE,
            {
                "last_scan_at": None,
                "last_scan_note": "Fresh start — ready to scan",
                "seen_ids": [],
                "items": [],
            },
        )
        return {"status": "success", "next_episode": "ep_1"}
