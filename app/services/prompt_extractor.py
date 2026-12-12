import io
import json
import re
import zipfile
from pathlib import Path
from typing import List, Dict, Any, Optional, Tuple

from app.services.json_store import DATA_LOCK, read_json, write_json_atomic, sanitize_filename

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / "data"
EPISODES_DIR = BASE_DIR / "episodes"
EPISODES_FILE = DATA_DIR / "episodes.json"
PROMPTS_FILE = DATA_DIR / "prompts.json"

TYPE_SORT_ORDER = {"image": 0, "video": 1, "voice": 2}
EXPECTED_FORMAT_MAP = {"image": ".png", "video": ".mp4", "voice": ".wav"}
KNOWN_MEDIA_EXTENSIONS = (
    ".png", ".jpg", ".jpeg", ".webp",
    ".mp4", ".mov", ".webm", ".mkv",
    ".wav", ".mp3", ".m4a", ".aac", ".ogg",
)


def _strip_media_extensions(name: str) -> str:
    """Strip trailing media extensions so copied filenames stay extension-free."""
    cleaned = str(name or "").strip()
    while cleaned:
        suffix = Path(cleaned).suffix.lower()
        if suffix in KNOWN_MEDIA_EXTENSIONS:
            cleaned = cleaned[: -len(suffix)]
        else:
            break
    return cleaned


def get_expected_format(prompt: Dict[str, Any]) -> str:
    """Return the required file format extension hint (e.g. .png, .mp4, .wav)."""
    if prompt.get("expected_format"):
        return str(prompt["expected_format"])
    return EXPECTED_FORMAT_MAP.get(prompt.get("type", "image"), "")


def get_expected_filename(prompt: Dict[str, Any]) -> str:
    """Return extension-free expected filename base (e.g. ep_141_s1_img) so Save As doesn't double extensions."""
    if prompt.get("expected_filename"):
        stripped = _strip_media_extensions(prompt["expected_filename"])
        if stripped:
            return stripped
    ep_id = prompt.get("episode_id", "ep")
    s_num = prompt.get("scene_number", 1)
    ptype = prompt.get("type", "image")
    stem_map = {
        "image": f"{ep_id}_s{s_num}_img",
        "video": f"{ep_id}_s{s_num}_video",
        "voice": f"{ep_id}_s{s_num}_voice",
    }
    return stem_map.get(ptype, f"{ep_id}_s{s_num}_{ptype}")


def _extract_episode_number(episode_id: str, ep_meta: Optional[Dict[str, Any]] = None) -> int:
    """Resolve numeric episode number from metadata or episode_id fallback."""
    if ep_meta and ep_meta.get("episode_number") is not None:
        try:
            return int(ep_meta["episode_number"])
        except (ValueError, TypeError):
            pass
    m = re.search(r"(\d+)", str(episode_id or ""))
    return int(m.group(1)) if m else 0


def annotate_and_sort_prompts(
    prompts: List[Dict[str, Any]],
    episodes: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """Sort prompts canonically by episode/scene/type and attach sequence + filename metadata."""
    if episodes is None and EPISODES_FILE.exists():
        try:
            with open(EPISODES_FILE, "r", encoding="utf-8") as ef:
                episodes = json.load(ef)
        except Exception:
            episodes = []
    ep_map = {e.get("id"): e for e in (episodes or []) if e.get("id")}

    # Copy dicts so callers never mutate shared JSON structures unexpectedly
    enriched = [dict(p) for p in prompts]

    def sort_key(p: Dict[str, Any]) -> Tuple[int, int, int, str]:
        ep_id = p.get("episode_id", "")
        ep_num = _extract_episode_number(ep_id, ep_map.get(ep_id))
        scene_num = int(p.get("scene_number") or 0)
        type_rank = TYPE_SORT_ORDER.get(p.get("type", ""), 99)
        return (ep_num, scene_num, type_rank, p.get("id", ""))

    enriched.sort(key=sort_key)

    # Group by episode to compute per-episode step numbers and fulfillment totals
    by_episode: Dict[str, List[Dict[str, Any]]] = {}
    for p in enriched:
        by_episode.setdefault(p.get("episode_id", "unknown"), []).append(p)

    for ep_id, ep_prompts in by_episode.items():
        ep_meta = ep_map.get(ep_id, {})
        ep_num = _extract_episode_number(ep_id, ep_meta)
        ep_title = ep_meta.get("title") or ep_prompts[0].get("episode_title") or ep_id
        ep_label = f"Ep {ep_num} — {ep_title}" if ep_num else ep_title
        total_steps = len(ep_prompts)
        fulfilled_count = sum(1 for item in ep_prompts if item.get("status") == "fulfilled")

        for idx, p in enumerate(ep_prompts, start=1):
            p["episode_number"] = ep_num
            p["episode_title"] = ep_title
            p["episode_label"] = ep_label
            p["episode_stage"] = ep_meta.get("stage", "Prompts Generated")
            p["step_number"] = idx
            p["episode_total_steps"] = total_steps
            p["episode_fulfilled_count"] = fulfilled_count
            p["episode_total_count"] = total_steps
            p["expected_filename"] = get_expected_filename(p)
            p["expected_format"] = get_expected_format(p)

    return enriched

def get_episode_folder(episode_id: str) -> Optional[Path]:
    """Locate the episode directory safely without substring collisions (e.g. ep_1 vs ep_10)."""
    if not EPISODES_DIR.exists():
        EPISODES_DIR.mkdir(parents=True, exist_ok=True)
        return None
    for item in EPISODES_DIR.iterdir():
        if item.is_dir() and (item.name == episode_id or item.name.startswith(f"{episode_id}_")):
            return item
    return None

def ensure_episode_folder(episode_id: str, title: str = "") -> Path:
    """Ensure the episode directory exists with media subfolder and meta.json."""
    existing = get_episode_folder(episode_id)
    if existing:
        (existing / "media").mkdir(parents=True, exist_ok=True)
        return existing
    
    slug = re.sub(r'[^a-zA-Z0-9]+', '-', title.lower()).strip('-') if title else "episode"
    folder_name = f"{episode_id}_{slug}"
    folder_path = EPISODES_DIR / folder_name
    folder_path.mkdir(parents=True, exist_ok=True)
    (folder_path / "media").mkdir(parents=True, exist_ok=True)
    return folder_path

def parse_script_to_scenes(script_text: str) -> List[Dict[str, Any]]:
    """
    Parses a markdown script into structured scene blocks.
    Supports formats produced by /yt-script and /yt-voice-direction:
    - [ON SCREEN: ...] / Visual: ...
    - Voice: ... / Dialogue: ...
    - Delivery: [...] / Tone: ... / Pacing: ...
    """
    if not script_text or not script_text.strip():
        return []

    lines = script_text.splitlines()
    scenes: List[Dict[str, Any]] = []
    
    current_title = "Hook"
    current_lines: List[str] = []
    in_section = False

    header_pattern = re.compile(r'^(#{1,3})\s+(.+)$')

    for line in lines:
        stripped = line.strip()
        match = header_pattern.match(stripped)
        if match:
            header_text = match.group(2).strip()
            # Skip top-level episode title like "# Title (Episode 1)"
            if match.group(1) == '#' and not any(k in header_text.lower() for k in ['hook', 'scene', 'beat', 'turn', 'payoff']):
                continue
            
            # Flush previous section if already inside a section
            if in_section and current_lines:
                parsed = _parse_scene_block(current_title, "\n".join(current_lines), len(scenes) + 1)
                if parsed:
                    scenes.append(parsed)
                current_lines = []
            
            current_title = header_text
            in_section = True
        else:
            if in_section:
                current_lines.append(line)

    # Flush final section
    if current_lines:
        parsed = _parse_scene_block(current_title, "\n".join(current_lines), len(scenes) + 1)
        if parsed:
            scenes.append(parsed)

    # Fallback: if no headers were matched at all, treat whole text as 1 scene or split by double newline
    if not scenes and script_text.strip():
        parsed = _parse_scene_block("Scene 1", script_text, 1)
        if parsed:
            scenes.append(parsed)

    return scenes

def _parse_scene_block(raw_title: str, block_text: str, scene_index: int) -> Dict[str, Any]:
    """Helper to extract visual, voice, and delivery cues from a block of script text."""
    # Clean title
    clean_title = re.sub(r'^[#\s*]+', '', raw_title).strip()
    
    # Normalize optional markdown bullets/bolding like "**Voice:**" or "- [ON SCREEN: ...]"
    norm_block = re.sub(r'^\s*(?:[-*]\s+)?(?:\*\*)?(ON[- ]SCREEN|Visuals?|Voice|Dialogue|Spoken|Delivery|Tone|Pacing)\s*(?:\*\*)?:', r'\1:', block_text, flags=re.IGNORECASE | re.MULTILINE)
    norm_block = re.sub(r'^\s*(?:[-*]\s+)?\[\*\*(ON[- ]SCREEN|Visuals?|Delivery):\*\*', r'[\1:', norm_block, flags=re.IGNORECASE | re.MULTILINE)

    # 1. Extract Visual / On-Screen
    visual = ""
    on_screen_match = re.search(r'\[ON[- ]SCREEN:\s*(.*?)\]', norm_block, re.IGNORECASE | re.DOTALL)
    if on_screen_match:
        visual = on_screen_match.group(1).strip()
    else:
        bracket_vis = re.search(r'\[Visuals?:\s*(.*?)\]', norm_block, re.IGNORECASE | re.DOTALL)
        if bracket_vis:
            visual = bracket_vis.group(1).strip()
        else:
            vis_match = re.search(
                r'Visuals?:\s*(.*?)(?=\n\s*(?:Voice|Dialogue|Spoken|\[?Delivery|Tone|Pacing|##|$))',
                norm_block,
                re.IGNORECASE | re.DOTALL,
            )
            if vis_match:
                visual = vis_match.group(1).strip()

    visual = re.sub(r'\s+', ' ', visual).strip()
    if not visual:
        desc_lines = []
        for l in norm_block.splitlines():
            l_str = l.strip()
            if l_str and not l_str.lower().startswith(('voice:', 'dialogue:', 'spoken:', 'delivery:', '[delivery:', 'tone:', 'pacing:', 'topic:', 'angle:')):
                desc_lines.append(l_str)
        visual = " ".join(desc_lines).strip() or f"Dynamic 9:16 vertical visual for {clean_title}"

    # 2. Extract Voice / Dialogue
    voice = ""
    voice_match = re.search(
        r'(?:Voice|Dialogue|Spoken):\s*(.*?)(?=\n\s*(?:\[?Delivery|Tone|Pacing|Visuals?|\[ON[- ]SCREEN|##|$))',
        norm_block,
        re.IGNORECASE | re.DOTALL,
    )
    if voice_match:
        voice = voice_match.group(1).strip()
    else:
        quoted = re.findall(r'"([^"]+)"', norm_block)
        if quoted:
            voice = " ".join(quoted)
        else:
            voice = visual

    voice = re.sub(r'\s+', ' ', voice).strip().strip('"')

    # 3. Extract Delivery / Tone / Pacing
    delivery = ""
    bracket_deliv = re.search(r'\[Delivery:\s*(.*?)\]', norm_block, re.IGNORECASE | re.DOTALL)
    if bracket_deliv:
        delivery = bracket_deliv.group(1).strip()
    else:
        deliv_match = re.search(
            r'Delivery:\s*(.*?)(?=\n\s*(?:Visuals?|\[ON[- ]SCREEN|Voice|Dialogue|Spoken|Tone|Pacing|##|$))',
            norm_block,
            re.IGNORECASE | re.DOTALL,
        )
        if deliv_match:
            delivery = deliv_match.group(1).strip()

    tone = "Warm, engaging, storytelling"
    tone_match = re.search(r'Tone:\s*(.*?)(?=\n|$)', norm_block, re.IGNORECASE)
    if tone_match:
        tone = tone_match.group(1).strip()

    pacing = "Measured, ~140 WPM"
    pacing_match = re.search(r'Pacing:\s*(.*?)(?=\n|$)', norm_block, re.IGNORECASE)
    if pacing_match:
        pacing = pacing_match.group(1).strip()

    return {
        "scene_number": scene_index,
        "scene_title": clean_title,
        "visual": visual,
        "voice": voice,
        "delivery": delivery or f"Tone: {tone}, Pacing: {pacing}",
        "tone": tone,
        "pacing": pacing
    }

_SCENE_VISUAL_PROFILES: List[Tuple[str, str, str]] = [
    (
        "16mm ultra-wide Dutch-tilt fisheye close-up angled dynamically for instant scroll-stop",
        "high-contrast cyan vs ember rim lighting, dramatic foreground depth, clean negative space near upper third",
        "punchy kinetic push-in with subtle handheld tension",
    ),
    (
        "90-degree top-down bird's-eye overhead framing revealing the full environment as a miniature story",
        "focused theatrical spotlight carving crisp shadows across deep indigo darkness",
        "smooth vertical crane pull-back revealing hidden context",
    ),
    (
        "tight over-the-shoulder suspense shot peering past dark out-of-focus foreground silhouettes",
        "atmospheric volumetric haze with complementary warm amber glow against cool teal shadows",
        "slow stalking dolly glide past blurred foreground edge",
    ),
    (
        "14mm worm's-eye low-angle hero framing looking steeply upward for towering dramatic scale",
        "bold backlit rim glow, sculpted chiaroscuro contrast, rich atmospheric depth",
        "sweeping upward tilt reveal with floating light particles",
    ),
    (
        "extreme macro detail insert isolating one symbolic tactile object in razor-thin bokeh",
        "crisp specular edge highlights against deep moody backdrop, punchy color pop",
        "silky rack-focus pull revealing micro-motion detail",
    ),
    (
        "stark backlit silhouette framed against blinding volumetric god-rays and dramatic reveal horizon",
        "molten gold vs obsidian shadow contrast, clean editorial composition",
        "steady atmospheric push toward the glowing reveal",
    ),
]

_EXISTING_ANGLE_RE = re.compile(
    r"\b(fisheye|worm'?s[- ]eye|bird'?s[- ]eye|overhead|top[- ]down|dutch[- ]tilt|macro|silhouette|over[- ]the[- ]shoulder|low[- ]angle|x[- ]ray|split[- ]screen)\b",
    re.I,
)


def _compose_creative_visual_prompt(
    visual: str,
    scene_num: int,
    total_scenes: int,
    scene_title: str,
    flow_dur_hint: str,
) -> Tuple[str, str]:
    """Build non-repetitive 9:16 image & motion prompts rotating camera angles and lighting by scene beat."""
    idx = (max(1, scene_num) - 1) % len(_SCENE_VISUAL_PROFILES)
    angle_cue, light_cue, motion_cue = _SCENE_VISUAL_PROFILES[idx]
    title_low = (scene_title or "").lower()
    is_hook = scene_num == 1 or "hook" in title_low
    is_payoff = scene_num == total_scenes or any(k in title_low for k in ("payoff", "reveal", "ending", "cliff"))

    if is_hook:
        angle_cue, light_cue, motion_cue = _SCENE_VISUAL_PROFILES[0]
        role_prefix = "Scroll-stopping 9:16 vertical opening Hook & cover keyframe"
    elif is_payoff:
        angle_cue, light_cue, motion_cue = _SCENE_VISUAL_PROFILES[5]
        role_prefix = "Dramatic 9:16 vertical Payoff keyframe"
    else:
        role_prefix = f"9:16 vertical story beat {scene_num}"

    if _EXISTING_ANGLE_RE.search(visual or ""):
        image_prompt = (
            f"{role_prefix}. {visual}. Shot with {light_cue}, vivid layered foreground-to-background depth, crisp tactile texture, photorealistic editorial look."
        )
    else:
        image_prompt = (
            f"{role_prefix}, {angle_cue}. {visual}. {light_cue}, crisp tactile texture, layered depth of field, zero generic clutter."
        )

    video_prompt = (
        f"9:16 vertical video (~{flow_dur_hint} continuous smooth shot matching voiceover). {visual}. "
        f"Camera: {motion_cue}. Continuous natural subject motion, no abrupt jump cuts, bold color contrast and atmospheric light."
    )
    return image_prompt, video_prompt


def generate_prompts_from_scenes(
    episode_id: str,
    episode_title: str,
    scenes: List[Dict[str, Any]]
) -> List[Dict[str, Any]]:
    """
    Transforms structured scene blocks into ready-to-run prompt manifests for:
    1. Gemini AI Studio (Non-repetitive 9:16 vertical images with rotating camera geometry)
    2. Flow Video (9:16 vertical motion clips)
    3. Flow Voice (Spoken stem audio with delivery direction)
    """
    prompts: List[Dict[str, Any]] = []
    total_scenes = len(scenes)

    for s in scenes:
        idx = s["scene_number"]
        stitle = s["scene_title"]
        vis = s["visual"]
        vc = s["voice"]
        deliv = s["delivery"]

        # Estimate spoken voice duration so Flow video prompts target matching duration
        word_count = len(vc.split())
        est_sec = round(max(4.0, word_count / 2.4), 1)
        flow_dur_hint = "8s" if est_sec >= 6.0 else "5s"
        img_prompt_text, vid_prompt_text = _compose_creative_visual_prompt(
            vis, idx, total_scenes, stitle, flow_dur_hint
        )

        # Prompt 1: Image (Gemini AI Studio / ChatGPT GPT-Image)
        img_id = f"q_{episode_id}_s{idx}_img"
        prompts.append({
            "id": img_id,
            "episode_id": episode_id,
            "episode_title": episode_title,
            "scene": stitle,
            "scene_number": idx,
            "badge_label": "Image (Gemini)",
            "target_tool": "Gemini",
            "model": "Gemini / ChatGPT Image (9:16)",
            "type": "image",
            "status": "pending",
            "bar_color": "bg-[#1FB6A6]",
            "status_label": "Pending asset",
            "prompt_heading": "Creative 9:16 Image Prompt (Varied Angle)",
            "prompt_text": img_prompt_text,
            "specs": ["Aspect: 9:16", f"Beat {idx}/{total_scenes} Angle", "Tool: Gemini / GPT Image"],
            "expected_filename": f"{episode_id}_s{idx}_img",
            "expected_format": ".png",
            "file_path": None,
            "fulfilled_file": None
        })

        # Prompt 2: Video (Flow / Veo 2)
        vid_id = f"q_{episode_id}_s{idx}_video"
        prompts.append({
            "id": vid_id,
            "episode_id": episode_id,
            "episode_title": episode_title,
            "scene": stitle,
            "scene_number": idx,
            "badge_label": "Video (Flow)",
            "target_tool": "Flow",
            "model": "Flow Video (Veo 2)",
            "type": "video",
            "status": "pending",
            "bar_color": "bg-[#FF5D3B]",
            "status_label": "Pending video clip",
            "prompt_heading": f"Flow Motion Prompt ({flow_dur_hint} · 9:16 Vertical)",
            "prompt_text": vid_prompt_text,
            "specs": ["Aspect: 9:16", f"Target Clip: ~{flow_dur_hint} (Voice ~{est_sec}s)", "Tool: Flow Video / Veo 2"],
            "expected_filename": f"{episode_id}_s{idx}_video",
            "expected_format": ".mp4",
            "file_path": None,
            "fulfilled_file": None
        })

        # Prompt 3: Voiceover Stem (Flow Voice / ElevenLabs)
        voice_id = f"q_{episode_id}_s{idx}_voice"
        prompts.append({
            "id": voice_id,
            "episode_id": episode_id,
            "episode_title": episode_title,
            "scene": stitle,
            "scene_number": idx,
            "badge_label": "Voice (TTS / Mic)",
            "target_tool": "TTS / Mic",
            "model": "Voiceover Stem",
            "type": "voice",
            "status": "pending",
            "bar_color": "bg-[#FFC53D]",
            "status_label": "Pending voice stem",
            "prompt_heading": f"Spoken Voice Line (~{est_sec}s target)",
            "prompt_text": f'"{vc}"\n\n[Delivery Cues: {deliv}]',
            "specs": [f"Est. Speech: ~{est_sec}s ({word_count} words)", f"Pacing: {s['pacing']}", f"Tone: {s['tone']}"],
            "expected_filename": f"{episode_id}_s{idx}_voice",
            "expected_format": ".wav",
            "file_path": None,
            "fulfilled_file": None
        })

    return prompts

def extract_and_save_prompts(episode_id: str, script_text: Optional[str] = None) -> Dict[str, Any]:
    """
    Core function that extracts prompts from script.md and saves them to:
    1. episodes/{ep_folder}/prompts.json
    2. data/prompts.json
    3. updates data/episodes.json stage and counts
    """
    with DATA_LOCK:
        if not EPISODES_FILE.exists():
            raise ValueError("data/episodes.json not found")

        episodes = read_json(EPISODES_FILE, [])
        if not isinstance(episodes, list):
            raise ValueError("data/episodes.json is invalid")

        target_ep = next((e for e in episodes if e.get("id") == episode_id), None)
        if not target_ep:
            raise ValueError(f"Episode {episode_id} not found in data/episodes.json")

        ep_title = target_ep.get("title", f"Episode {episode_id}")
        ep_folder = ensure_episode_folder(episode_id, ep_title)

        # 2. Get Script Text
        if not script_text:
            script_file = ep_folder / "script.md"
            if script_file.exists():
                script_text = script_file.read_text(encoding="utf-8")
            else:
                raise ValueError(f"No script.md found in {ep_folder.name}. Save a script first!")

        if not script_text.strip():
            raise ValueError("Script is empty. Please draft or save script content before extracting prompts.")

        # 3. Parse Scenes & Generate Prompts
        scenes = parse_script_to_scenes(script_text)
        if not scenes:
            raise ValueError("Could not parse any scenes from the script. Ensure headings like '## Hook' or '## Scene 1' exist.")

        new_prompts = generate_prompts_from_scenes(episode_id, ep_title, scenes)

        # 4. Save to episodes/{ep_folder}/prompts.json
        write_json_atomic(ep_folder / "prompts.json", new_prompts)

        # 5. Merge into data/prompts.json (replace old prompts for this episode)
        all_prompts = read_json(PROMPTS_FILE, [])
        if not isinstance(all_prompts, list):
            all_prompts = []
        all_prompts = [p for p in all_prompts if p.get("episode_id") != episode_id]
        all_prompts.extend(new_prompts)
        write_json_atomic(PROMPTS_FILE, all_prompts)

        # 6. Update Episode state
        target_ep["stage"] = "Prompts Generated"
        target_ep["status"] = "media-pending"
        target_ep["total_prompts"] = len(new_prompts)
        target_ep["fulfilled_prompts"] = 0
        target_ep["progress"] = 0
        target_ep["script_status"] = "Prompts Extracted"

        write_json_atomic(EPISODES_FILE, episodes)
        write_json_atomic(ep_folder / "meta.json", target_ep)

    # 7. Automated Email Notification via Gmail SMTP
    notification_result = None
    try:
        from app.services.email_service import send_notification
        
        img_count = sum(1 for p in new_prompts if p.get("type") == "image")
        vid_count = sum(1 for p in new_prompts if p.get("type") == "video")
        voice_count = sum(1 for p in new_prompts if p.get("type") == "voice")
        total_count = len(new_prompts)

        scene_lines = [f"  • Scene {s['scene_number']}: {s['scene_title']}" for s in scenes]
        scene_summary = "\n".join(scene_lines)

        subject = f"YT Shorts: {ep_title} ({episode_id}) — {total_count} New Pending Prompts Waiting"
        message = (
            f"The Script-to-Prompts Auto-Extractor has populated prompts.json for:\n"
            f"Episode: {ep_title} ({episode_id})\n\n"
            f"Total Prompts Waiting for Fulfillment: {total_count}\n"
            f"  • Image Prompts (Gemini / Imagen 3): {img_count}\n"
            f"  • Video Prompts (Flow / Veo 2): {vid_count}\n"
            f"  • Voice Stems (Flow Voice / ElevenLabs): {voice_count}\n\n"
            f"Scenes Covered ({len(scenes)}):\n"
            f"{scene_summary}\n\n"
            f"Next Steps:\n"
            f"1. Open Prompt Queue in YT Shorts and copy scene prompts into Gemini & Flow.\n"
            f"2. Upload generated media per prompt row or via Upload Zip to fulfill.\n"
        )
        notification_result = send_notification(subject=subject, message=message)
    except Exception as e:
        notification_result = {"status": "error", "message": str(e)}

    return {
        "status": "success",
        "episode_id": episode_id,
        "scenes_count": len(scenes),
        "prompts_count": len(new_prompts),
        "prompts": new_prompts,
        "notification": notification_result
    }

def generate_batch_export_bundle(
    episode_id: Optional[str] = "all",
    status_filter: str = "all"
) -> Dict[str, Any]:
    """
    Build a synchronized export bundle containing counts by type, expected filenames
    checklist (matching the Prompt Queue rows), and the formatted prompt packet text.
    """
    empty_bundle = {
        "episode_id": episode_id or "all",
        "episode_label": "All Episodes" if not episode_id or episode_id == "all" else episode_id,
        "status_filter": status_filter,
        "total_count": 0,
        "counts": {"image": 0, "video": 0, "voice": 0},
        "items": [],
        "export_text": "No prompts available to export."
    }

    if not PROMPTS_FILE.exists():
        return empty_bundle

    with open(PROMPTS_FILE, "r", encoding="utf-8") as pf:
        raw_prompts = json.load(pf)

    prompts = annotate_and_sort_prompts(raw_prompts)

    if episode_id and episode_id != "all":
        prompts = [p for p in prompts if p.get("episode_id") == episode_id]

    if status_filter and status_filter != "all":
        prompts = [p for p in prompts if p.get("status") == status_filter]

    if not prompts:
        label = empty_bundle["episode_label"]
        empty_bundle["export_text"] = f"No {status_filter if status_filter != 'all' else ''} prompts found for export ({label}).".replace("  ", " ")
        return empty_bundle

    images = [p for p in prompts if p.get("type") == "image"]
    videos = [p for p in prompts if p.get("type") == "video"]
    voices = [p for p in prompts if p.get("type") == "voice"]

    if episode_id and episode_id != "all":
        ep_label = prompts[0].get("episode_label", episode_id)
    else:
        ep_count = len({p.get("episode_id") for p in prompts})
        ep_label = f"All Episodes ({ep_count} episodes)"

    out = []
    out.append("=" * 80)
    out.append(f"YT SHORTS PROMPT PACKET — {ep_label.upper()}")
    out.append(f"Scope: {status_filter.title()} Prompts")
    out.append(f"Total Prompts: {len(prompts)} ({len(images)} images, {len(videos)} videos, {len(voices)} voice stems)")
    out.append("Aspect Ratio: 9:16 (YouTube Shorts)")
    out.append("Workflow: Copy prompt -> Generate in Gemini / Flow -> Save using File Name (keep tool format .png / .mp4 / .wav) -> Bulk Zip Upload")
    out.append("=" * 80)
    out.append("")

    def _append_section(title: str, items: List[Dict[str, Any]], label: str) -> None:
        out.append("-" * 80)
        out.append(title)
        out.append("-" * 80)
        if not items:
            out.append("None included.")
            out.append("")
            return
        for p in items:
            s_num = p.get("scene_number", 1)
            expected_name = get_expected_filename(p)
            expected_fmt = get_expected_format(p)
            step_str = f"Step {p.get('step_number', 1)} of {p.get('episode_total_steps', len(prompts))}"
            out.append(f"[{p.get('episode_label', p.get('episode_id'))}] • {step_str} • Scene {s_num}: {p.get('scene', '')}")
            out.append(f"Target Tool: {p.get('target_tool', '')} ({p.get('model', '')})")
            out.append(f"Save file name: {expected_name}  [Format: {expected_fmt}]")
            out.append(f"{label}:")
            out.append(p.get("prompt_text", ""))
            out.append("")

    _append_section("PART 1: GOOGLE AI STUDIO (GEMINI / IMAGEN 3) — IMAGE PROMPTS (9:16)", images, "PROMPT")
    _append_section("PART 2: FLOW VIDEO PROMPTS (9:16 VERTICAL MOTION)", videos, "PROMPT")
    _append_section("PART 3: FLOW VOICE & AUDIO STEMS", voices, "SCRIPT & DELIVERY")

    out.append("=" * 80)
    out.append("END OF PROMPT PACKET")
    out.append("=" * 80)

    checklist_items = [
        {
            "id": p.get("id"),
            "episode_id": p.get("episode_id"),
            "episode_label": p.get("episode_label"),
            "step_number": p.get("step_number"),
            "episode_total_steps": p.get("episode_total_steps"),
            "scene_number": p.get("scene_number"),
            "scene": p.get("scene"),
            "type": p.get("type"),
            "target_tool": p.get("target_tool"),
            "expected_filename": get_expected_filename(p),
            "expected_format": get_expected_format(p),
            "status": p.get("status"),
        }
        for p in prompts
    ]

    return {
        "episode_id": episode_id or "all",
        "episode_label": ep_label,
        "status_filter": status_filter,
        "total_count": len(prompts),
        "counts": {
            "image": len(images),
            "video": len(videos),
            "voice": len(voices),
        },
        "items": checklist_items,
        "export_text": "\n".join(out)
    }


def generate_batch_export_text(
    episode_id: Optional[str] = None,
    status_filter: str = "all"
) -> str:
    """
    Generates a structured prompt packet formatted for copy/pasting
    into Google AI Studio (Gemini Pro / Imagen 3) and Flow.
    """
    return generate_batch_export_bundle(
        episode_id=episode_id or "all",
        status_filter=status_filter
    )["export_text"]

def match_file_to_prompt(filename: str, prompts: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """
    Intelligently matches a media file to one of the candidate prompts.
    Matching precedence:
    1. Exact prompt ID contained in filename (e.g. 'q_ep_141_s1_img.png')
    1b. Exact expected stem match (e.g. 'ep_141_s1_img.png')
    2. Episode number scoping + scene shorthand (e.g. 'ep_2_is1_img', 's1_video', 'scene_2_voice')
    3. Hook / Payoff semantic match
    """
    fn_lower = filename.lower()
    base_name = _strip_media_extensions(Path(filename).name).lower()

    # Determine file media category from extension
    ext = Path(filename).suffix.lower()
    is_img = ext in ('.png', '.jpg', '.jpeg', '.webp')
    is_vid = ext in ('.mp4', '.mov', '.webm', '.mkv')
    is_audio = ext in ('.wav', '.mp3', '.m4a', '.aac', '.ogg')

    target_type = "image" if is_img else ("video" if is_vid else ("voice" if is_audio else None))

    # 1. Exact prompt ID match
    for p in prompts:
        pid = p["id"].lower()
        if pid in fn_lower or pid in base_name:
            return p

    # 1b. Exact expected basename match (e.g. ep_141_s1_img.png -> ep_141_s1_img)
    for p in prompts:
        if target_type and p.get("type") != target_type:
            continue
        exp_stem = get_expected_filename(p).lower()
        if exp_stem and (
            base_name == exp_stem
            or base_name.startswith(f"{exp_stem}_")
            or base_name.startswith(f"{exp_stem}-")
        ):
            return p

    # Scope by explicit episode number in filename when present (e.g. ep_2_s1_img -> only ep_2)
    ep_match = re.search(r'(?:^|[_\-\s])ep[_\-\s]?(\d+)(?:[_\-\s]|$)', base_name)
    scoped_prompts = prompts
    scene_probe_name = base_name
    if ep_match:
        target_ep_num = int(ep_match.group(1))
        ep_filtered = [p for p in prompts if _extract_episode_number(p.get("episode_id", "")) == target_ep_num]
        if not ep_filtered:
            return None
        scoped_prompts = ep_filtered
        scene_probe_name = (base_name[:ep_match.start()] + "_" + base_name[ep_match.end():]).strip("_ -")

    # 2. Scene number + type match (supports s1, is1, sc1, scene_1, scene 1)
    explicit_scene = re.search(r'(?:^|[_\-\s])(?:[iv]?s|sc|scene)[_\-\s]?(\d+)', scene_probe_name)
    if explicit_scene:
        target_scene_num = int(explicit_scene.group(1))
    else:
        isolated_num = re.search(r'(?:^|[_\-\s])(\d+)(?:[_\-\s]|$)', scene_probe_name)
        target_scene_num = int(isolated_num.group(1)) if isolated_num else None

    hook_match = "hook" in base_name
    payoff_match = "payoff" in base_name
    thumb_match = "thumb" in base_name or "cover" in base_name
    max_scene_num = max((int(x.get("scene_number") or 0) for x in scoped_prompts), default=0)

    if thumb_match and is_img:
        for p in scoped_prompts:
            if p.get("is_thumbnail") or p.get("scene_number") == 0 or "thumb" in str(p.get("expected_filename") or "").lower():
                return p

    for p in scoped_prompts:
        if target_type and p.get("type") != target_type:
            continue
        if p.get("is_thumbnail") and not thumb_match:
            continue

        p_type = p.get("type", "")
        if p_type == "image" and any(k in base_name for k in ['vid', 'video', 'voice', 'audio']):
            continue
        if p_type == "video" and any(k in base_name for k in ['img', 'image', 'photo', 'voice', 'audio']):
            continue
        if p_type == "voice" and any(k in base_name for k in ['img', 'image', 'photo', 'vid', 'video']):
            continue

        p_scene_num = p.get("scene_number")

        if hook_match and ("hook" in p.get("scene", "").lower() or p_scene_num == 1):
            return p

        if payoff_match and ("payoff" in p.get("scene", "").lower() or (max_scene_num > 0 and p_scene_num == max_scene_num)):
            return p

        if target_scene_num is not None and p_scene_num == target_scene_num:
            return p

    return None


def _fulfill_matched_media_item(
    all_prompts: List[Dict[str, Any]],
    candidate_prompts: List[Dict[str, Any]],
    raw_name: str,
    file_bytes: bytes,
    target_episode_id: Optional[str],
    source_label: str,
    matched_results: List[Dict[str, Any]],
    unmatched_files: List[str],
    affected_episode_ids: set,
) -> List[Dict[str, Any]]:
    """Shared fulfillment matcher & writer used by both direct multi-file upload and ZIP unpack."""
    clean_raw = Path(raw_name).name
    ext = Path(clean_raw).suffix.lower()
    if ext not in KNOWN_MEDIA_EXTENSIONS:
        unmatched_files.append(f"{clean_raw} (Unsupported extension)")
        return candidate_prompts

    matched_prompt = match_file_to_prompt(clean_raw, candidate_prompts)
    if not matched_prompt:
        unmatched_files.append(clean_raw)
        return candidate_prompts

    ep_id = matched_prompt.get("episode_id", target_episode_id or "common")
    affected_episode_ids.add(ep_id)

    ep_folder = ensure_episode_folder(ep_id, matched_prompt.get("episode_title", ""))
    dest_media = ep_folder / "media"
    dest_media.mkdir(parents=True, exist_ok=True)

    safe_name = sanitize_filename(clean_raw, fallback=f"{matched_prompt['id']}{ext}")
    sibling_conflict = any(
        p.get("id") != matched_prompt["id"]
        and p.get("episode_id") == ep_id
        and p.get("fulfilled_file") == safe_name
        for p in all_prompts
    )
    if sibling_conflict:
        safe_name = f"{Path(safe_name).stem}_{matched_prompt['id']}{Path(safe_name).suffix}"

    saved_path = dest_media / safe_name
    saved_path.write_bytes(file_bytes)
    rel_path = str(saved_path.relative_to(BASE_DIR)).replace("\\", "/")

    matched_prompt["status"] = "fulfilled"
    matched_prompt["status_label"] = source_label
    matched_prompt["bar_color"] = "bg-[#1FB6A6]"
    matched_prompt["file_path"] = rel_path
    matched_prompt["fulfilled_file"] = safe_name

    matched_results.append({
        "filename": safe_name,
        "prompt_id": matched_prompt["id"],
        "scene": matched_prompt.get("scene"),
        "type": matched_prompt.get("type"),
        "path": rel_path,
    })

    return [p for p in candidate_prompts if p["id"] != matched_prompt["id"]]


def _sync_after_bulk_fulfill(all_prompts: List[Dict[str, Any]], affected_episode_ids: set) -> None:
    write_json_atomic(PROMPTS_FILE, all_prompts)
    episodes = read_json(EPISODES_FILE, [])
    if not isinstance(episodes, list):
        episodes = []

    for ep_id in affected_episode_ids:
        ep_folder = get_episode_folder(ep_id)
        ep_prompts = [p for p in all_prompts if p.get("episode_id") == ep_id]
        if ep_folder:
            write_json_atomic(ep_folder / "prompts.json", ep_prompts)

        for ep in episodes:
            if ep.get("id") == ep_id:
                fulfilled_count = sum(1 for p in ep_prompts if p.get("status") == "fulfilled")
                total_count = len(ep_prompts)
                ep["fulfilled_prompts"] = fulfilled_count
                ep["total_prompts"] = total_count
                ep["progress"] = int((fulfilled_count / total_count) * 100) if total_count > 0 else 0
                if total_count > 0 and ep["progress"] == 100 and ep.get("status") not in ("scheduled", "published"):
                    ep["status"] = "in-assembly"
                    ep["stage"] = "Ready for Assembly"
                if ep_folder:
                    write_json_atomic(ep_folder / "meta.json", ep)
                break

    write_json_atomic(EPISODES_FILE, episodes)


def bulk_fulfill_from_files(
    files_payload: List[Tuple[str, bytes]],
    target_episode_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Match multiple direct uploaded files (and/or .zip archives) to pending prompts cleanly."""
    max_entry_bytes = 150 * 1024 * 1024
    max_total_uncompressed = 500 * 1024 * 1024

    with DATA_LOCK:
        if not PROMPTS_FILE.exists():
            raise ValueError("data/prompts.json not found")

        all_prompts = read_json(PROMPTS_FILE, [])
        if not isinstance(all_prompts, list):
            raise ValueError("data/prompts.json is invalid")

        if target_episode_id and target_episode_id != "all":
            candidate_prompts = [p for p in all_prompts if p.get("episode_id") == target_episode_id and p.get("status") != "fulfilled"]
        else:
            candidate_prompts = [p for p in all_prompts if p.get("status") != "fulfilled"]

        matched_results: List[Dict[str, Any]] = []
        unmatched_files: List[str] = []
        affected_episode_ids = set()
        total_uncompressed = 0

        for orig_name, raw_bytes in files_payload:
            clean_name = Path(orig_name or "").name
            if not clean_name or clean_name.startswith((".", "__MACOSX")):
                continue
            if clean_name.lower().endswith(".zip"):
                try:
                    with zipfile.ZipFile(io.BytesIO(raw_bytes), "r") as z:
                        for item in z.infolist():
                            if item.is_dir():
                                continue
                            entry_name = Path(item.filename).name
                            if not entry_name or entry_name.startswith((".", "__MACOSX")):
                                continue
                            if item.file_size > max_entry_bytes:
                                unmatched_files.append(f"{entry_name} (Exceeds 150 MB entry limit)")
                                continue
                            total_uncompressed += max(0, int(item.file_size or 0))
                            if total_uncompressed > max_total_uncompressed:
                                raise ValueError("Archive uncompressed contents exceed 500 MB safety limit.")
                            entry_bytes = z.read(item.filename)
                            if len(entry_bytes) > max_entry_bytes:
                                unmatched_files.append(f"{entry_name} (Exceeds 150 MB entry limit)")
                                continue
                            candidate_prompts = _fulfill_matched_media_item(
                                all_prompts, candidate_prompts, entry_name, entry_bytes,
                                target_episode_id, "Fulfilled via Zip",
                                matched_results, unmatched_files, affected_episode_ids,
                            )
                except ValueError:
                    raise
                except Exception as exc:
                    unmatched_files.append(f"{clean_name} (Invalid zip: {str(exc)[:60]})")
            else:
                if len(raw_bytes) > max_entry_bytes:
                    unmatched_files.append(f"{clean_name} (Exceeds 150 MB file limit)")
                    continue
                candidate_prompts = _fulfill_matched_media_item(
                    all_prompts, candidate_prompts, clean_name, raw_bytes,
                    target_episode_id, "Fulfilled via Auto-Upload",
                    matched_results, unmatched_files, affected_episode_ids,
                )

        _sync_after_bulk_fulfill(all_prompts, affected_episode_ids)

        return {
            "status": "success",
            "fulfilled_count": len(matched_results),
            "matched_items": matched_results,
            "unmatched_count": len(unmatched_files),
            "unmatched_files": unmatched_files,
            "affected_episodes": list(affected_episode_ids),
        }


def bulk_fulfill_from_zip(
    zip_bytes: bytes,
    target_episode_id: Optional[str] = None
) -> Dict[str, Any]:
    """Unpack a .zip archive, auto-match files to pending prompts, and sync episode states."""
    return bulk_fulfill_from_files([("upload.zip", zip_bytes)], target_episode_id=target_episode_id)
