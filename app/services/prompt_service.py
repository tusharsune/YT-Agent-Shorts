from pathlib import Path
from typing import List, Dict, Any, Optional

from app.services.json_store import DATA_LOCK, read_json, write_json_atomic, sanitize_filename
from app.services.prompt_extractor import annotate_and_sort_prompts

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / "data"
EPISODES_DIR = BASE_DIR / "episodes"
PROMPTS_FILE = DATA_DIR / "prompts.json"
EPISODES_FILE = DATA_DIR / "episodes.json"


def _match_episode_dir(ep_dir: Path, ep_id: str) -> bool:
    return ep_dir.is_dir() and (ep_dir.name == ep_id or ep_dir.name.startswith(f"{ep_id}_"))


def _locate_episode_dir(ep_id: str) -> Optional[Path]:
    if not EPISODES_DIR.exists():
        return None
    for item in EPISODES_DIR.iterdir():
        if _match_episode_dir(item, ep_id):
            return item
    return None


def get_prompts(
    status_filter: Optional[str] = "all",
    type_filter: Optional[str] = "all",
    search: Optional[str] = "",
    episode_id: Optional[str] = "all"
) -> List[Dict[str, Any]]:
    with DATA_LOCK:
        prompts = read_json(PROMPTS_FILE, [])
        if not isinstance(prompts, list) or not prompts:
            return []

    # Enrich and sort canonically before filtering so step numbers & episode totals stay accurate
    enriched = annotate_and_sort_prompts(prompts)

    query = (search or "").lower().strip()
    filtered = []
    for p in enriched:
        if episode_id and episode_id != "all" and p.get("episode_id") != episode_id:
            continue
        if status_filter and status_filter != "all" and p.get("status") != status_filter:
            continue
        if type_filter and type_filter != "all" and p.get("type") != type_filter:
            continue
        if query:
            searchable = (
                f"{p.get('episode_label', '')} {p.get('episode_title', '')} "
                f"{p.get('prompt_text', '')} {p.get('model', '')} {p.get('scene', '')} "
                f"{p.get('expected_filename', '')}"
            ).lower()
            if query not in searchable:
                continue
        filtered.append(p)

    return filtered


def fulfill_prompt_with_file(
    prompt_id: str,
    filename: str,
    file_bytes: bytes
) -> Optional[Dict[str, Any]]:
    with DATA_LOCK:
        if not PROMPTS_FILE.exists():
            return None
        prompts = read_json(PROMPTS_FILE, [])
        if not isinstance(prompts, list):
            return None

        target_prompt = next((p for p in prompts if p.get("id") == prompt_id), None)
        if not target_prompt:
            return None

        ep_id = target_prompt.get("episode_id", "common")
        ep_dir = _locate_episode_dir(ep_id)
        dest_dir = (ep_dir / "media") if ep_dir else (BASE_DIR / "assets")
        dest_dir.mkdir(parents=True, exist_ok=True)

        safe_name = sanitize_filename(filename, fallback=f"{prompt_id}.bin")
        # Avoid silently overwriting another prompt's already-fulfilled file with the same generic name
        sibling_conflict = any(
            p.get("id") != prompt_id
            and p.get("episode_id") == ep_id
            and p.get("fulfilled_file") == safe_name
            for p in prompts
        )
        if sibling_conflict:
            stem = Path(safe_name).stem
            suffix = Path(safe_name).suffix
            safe_name = f"{stem}_{prompt_id}{suffix}"

        saved_file = dest_dir / safe_name
        saved_file.write_bytes(file_bytes)

        rel_path = str(saved_file.relative_to(BASE_DIR)).replace("\\", "/")

        target_prompt["status"] = "fulfilled"
        target_prompt["status_label"] = "Fulfilled just now"
        target_prompt["bar_color"] = "bg-[#1FB6A6]"
        target_prompt["file_path"] = rel_path
        target_prompt["fulfilled_file"] = safe_name

        write_json_atomic(PROMPTS_FILE, prompts)

        # Sync into per-episode prompts.json
        if ep_dir:
            ep_prompts_file = ep_dir / "prompts.json"
            if ep_prompts_file.exists():
                ep_prompts = read_json(ep_prompts_file, [])
                if isinstance(ep_prompts, list):
                    for ep_p in ep_prompts:
                        if ep_p.get("id") == prompt_id:
                            ep_p.update(target_prompt)
                    write_json_atomic(ep_prompts_file, ep_prompts)

        # Sync episode progress and meta.json together
        _sync_single_episode_progress(ep_id, prompts, ep_dir)
        return target_prompt


def _sync_single_episode_progress(
    ep_id: str,
    all_prompts: List[Dict[str, Any]],
    ep_dir: Optional[Path],
) -> None:
    episodes = read_json(EPISODES_FILE, [])
    if not isinstance(episodes, list):
        return
    for ep in episodes:
        if ep.get("id") == ep_id:
            ep_prompts = [p for p in all_prompts if p.get("episode_id") == ep_id]
            fulfilled = sum(1 for p in ep_prompts if p.get("status") == "fulfilled")
            total = len(ep_prompts)
            ep["fulfilled_prompts"] = fulfilled
            ep["total_prompts"] = total
            ep["progress"] = int((fulfilled / total) * 100) if total > 0 else 0
            if total > 0 and ep["progress"] == 100 and ep.get("status") not in ("scheduled", "published"):
                ep["status"] = "in-assembly"
                ep["stage"] = "Ready for Assembly"
            if ep_dir:
                write_json_atomic(ep_dir / "meta.json", ep)
            break
    write_json_atomic(EPISODES_FILE, episodes)


def mark_prompt_fulfilled(prompt_id: str) -> Optional[Dict[str, Any]]:
    with DATA_LOCK:
        if not PROMPTS_FILE.exists():
            return None
        prompts = read_json(PROMPTS_FILE, [])
        if not isinstance(prompts, list):
            return None

        target_prompt = next((p for p in prompts if p.get("id") == prompt_id), None)
        if not target_prompt:
            return None

        target_prompt["status"] = "fulfilled"
        target_prompt["status_label"] = "Fulfilled manually"
        target_prompt["bar_color"] = "bg-primary-container"
        write_json_atomic(PROMPTS_FILE, prompts)

        ep_id = target_prompt.get("episode_id", "")
        ep_dir = _locate_episode_dir(ep_id) if ep_id else None
        if ep_dir:
            ep_prompts_file = ep_dir / "prompts.json"
            if ep_prompts_file.exists():
                ep_prompts = read_json(ep_prompts_file, [])
                if isinstance(ep_prompts, list):
                    for ep_p in ep_prompts:
                        if ep_p.get("id") == prompt_id:
                            ep_p.update(target_prompt)
                    write_json_atomic(ep_prompts_file, ep_prompts)

        if ep_id:
            _sync_single_episode_progress(ep_id, prompts, ep_dir)
        return target_prompt
