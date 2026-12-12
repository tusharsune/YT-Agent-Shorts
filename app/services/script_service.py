import json
import os
import re
import subprocess
import sys
import threading
from pathlib import Path
from typing import Dict, Any, List, Optional, Tuple

import requests

from app.services import email_service
from app.services.json_store import DATA_LOCK, read_json, write_json_atomic

BASE_DIR = Path(__file__).resolve().parent.parent.parent
AGENTS_DIR = BASE_DIR / ".agents"
SKILLS_DIR = AGENTS_DIR / "skills"
DATA_DIR = BASE_DIR / "data"
EPISODES_DIR = BASE_DIR / "episodes"
EPISODES_FILE = DATA_DIR / "episodes.json"
VOICE_MD_FILE = AGENTS_DIR / "youtube" / "voice.md"


def _match_episode_dir(item: Path, episode_id: str) -> bool:
    return item.is_dir() and (item.name == episode_id or item.name.startswith(f"{episode_id}_"))


def _locate_episode_dir(episode_id: str) -> Optional[Path]:
    if not EPISODES_DIR.exists():
        return None
    for item in EPISODES_DIR.iterdir():
        if _match_episode_dir(item, episode_id):
            return item
    return None


def _persist_episode_score(episode_id: str, new_score: int) -> None:
    if not episode_id or not EPISODES_FILE.exists():
        return
    try:
        with DATA_LOCK:
            episodes = read_json(EPISODES_FILE, [])
            updated = None
            for ep in episodes:
                if ep.get("id") == episode_id:
                    ep["score"] = new_score
                    updated = ep
                    break
            if updated:
                write_json_atomic(EPISODES_FILE, episodes)
                ep_dir = _locate_episode_dir(episode_id)
                if ep_dir and (ep_dir / "meta.json").exists():
                    write_json_atomic(ep_dir / "meta.json", updated)
    except Exception:
        pass


def _parse_cli_json_array(stdout: str) -> List[Dict[str, Any]]:
    raw = (stdout or "").strip()
    start = raw.find("[")
    if start == -1:
        return []
    try:
        parsed = json.loads(raw[start:])
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def run_hookscore(hook_text: str, episode_id: Optional[str] = None) -> Dict[str, Any]:
    hookscore_script = SKILLS_DIR / "yt-script" / "hookscore.py"
    if not hookscore_script.exists():
        return {"error": "hookscore.py tool not found"}

    try:
        proc = subprocess.run(
            [sys.executable, str(hookscore_script), "--json", "--hook", hook_text],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        parsed_rows = _parse_cli_json_array(proc.stdout)
        first = parsed_rows[0] if parsed_rows else {}

        score_val = int(first.get("verdict", 50))
        metrics = first.get("properties", {})
        band = first.get("band", "WEAK")
        formula = first.get("formula", "Unclassified")

        weakest_key = min(metrics, key=metrics.get) if metrics else None
        fix_map = {
            "SPECIFICITY": "Swap one vague adjective for a number, a name, or a time.",
            "ADDRESS": "Say 'you' in the first six words.",
            "STAKES": "Name what it costs them to keep doing it the old way.",
            "CURIOSITY": "Cut the half of the sentence that answers itself.",
            "BREVITY": "Aim for 9 to 24 words — spoken cleanly in under 10 seconds.",
        }
        weakest_tip = f"{weakest_key}: {fix_map[weakest_key]}" if weakest_key in fix_map else ""

        if episode_id:
            _persist_episode_score(episode_id, score_val)

        return {
            "score": score_val,
            "band": band,
            "formula": formula,
            "hook_tested": hook_text,
            "metrics": metrics,
            "weakest": weakest_key,
            "weakest_tip": weakest_tip,
        }
    except Exception as e:
        return {"error": str(e), "score": 50, "metrics": {}}


def run_title_linter(title: str, thumbnail: str = "") -> Dict[str, Any]:
    title_script = SKILLS_DIR / "yt-package" / "title.py"
    if not title_script.exists():
        return {"error": "title.py tool not found"}

    try:
        cmd = [sys.executable, str(title_script), "--json", "--title", title]
        if thumbnail.strip():
            cmd.extend(["--thumb", thumbnail.strip()])
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15, check=False)
        rows = _parse_cli_json_array(proc.stdout)
        if rows:
            return rows[0]
        return {"error": proc.stderr.strip() or "Failed to lint title"}
    except Exception as e:
        return {"error": str(e)}


def generate_ideate(mode: str = "A", seed: str = "") -> Dict[str, Any]:
    if mode == "A" or not seed:
        return {
            "topic": "The Two-Second Plot Twist Nobody Sees Coming",
            "angle": "Starts with a hyper-familiar everyday mood or trending song vibe, then flips the meaning right on the beat drop.",
            "working_title": "She Thought This Walk Was Normal Until 0:06",
            "thumbnail_concept": "Dramatic high-contrast vertical silhouette walking under moody light before a sudden reveal.",
            "why_this_works": "Pairs universal human curiosity and trending audio pacing with a punchy emotional turn.",
            "mode": "Mode A — Autonomous"
        }
    cleaned_seed = seed.strip()
    return {
        "topic": f"The Untold Twist Behind: {cleaned_seed}",
        "angle": f"Taking '{cleaned_seed}' beyond the obvious joke or clip and revealing a sharp emotional contrast right at the payoff.",
        "working_title": f"Wait Until You Notice This In {cleaned_seed[:28]}",
        "thumbnail_concept": "High-contrast split frame comparing the calm setup moment against the unexpected final reveal.",
        "why_this_works": "Transforms a viral seed into a high-retention vertical story without relying on clickbait.",
        "mode": "Mode B — Seeded"
    }


def generate_voice_direction_cues(script_text: str) -> List[Dict[str, Any]]:
    return [
        {
            "scene": "Scene 1: The Hook",
            "tone": "Warm, curious, grounded",
            "pacing": "Gentle start, ~135 WPM",
            "character_voice": "Storyteller by the fireside; calm, genuine",
            "delivery_cue": "Pause 0.5s right before the main reveal or contrast."
        },
        {
            "scene": "Scene 2: The Tension",
            "tone": "Focused, building quiet intensity",
            "pacing": "Measured, subtle acceleration",
            "character_voice": "Intimate guide leaning in to share a secret",
            "delivery_cue": "Emphasize the physical effort; let the breath land before the next line."
        },
        {
            "scene": "Scene 3: The Payoff",
            "tone": "Awed, resonant, peaceful",
            "pacing": "Gentle swell, then slow landing",
            "character_voice": "A person witnessing a moment of quiet perfection",
            "delivery_cue": "Let the final word hang in silence without immediately cutting away."
        }
    ]


def extract_tags_from_markdown(markdown_text: str) -> List[str]:
    """Extract comma-separated SEO tags from a `Tags: ...` line in script.md."""
    m = re.search(r"^Tags:\s*(.+)$", markdown_text or "", re.M | re.I)
    if not m:
        return []
    raw_items = [t.strip().lstrip("#") for t in m.group(1).split(",")]
    seen = set()
    cleaned: List[str] = []
    for item in raw_items:
        tag = re.sub(r"[<>]", "", item).strip()
        if not tag or tag.lower() in seen:
            continue
        seen.add(tag.lower())
        cleaned.append(tag)
    return cleaned[:25]


def get_script_by_episode_id(episode_id: str) -> Dict[str, Any]:
    ep_dir = _locate_episode_dir(episode_id)
    if ep_dir:
        script_file = ep_dir / "script.md"
        meta_file = ep_dir / "meta.json"
        meta = {}
        if meta_file.exists():
            try:
                meta = json.loads(meta_file.read_text(encoding="utf-8"))
            except Exception:
                meta = {}
        content = script_file.read_text(encoding="utf-8") if script_file.exists() else ""
        tags = meta.get("tags") or extract_tags_from_markdown(content)
        return {
            "episode_id": episode_id,
            "title": meta.get("title", "Episode Script"),
            "content": content,
            "score": meta.get("score", 78),
            "status": meta.get("script_status", "Draft"),
            "target_duration": meta.get("target_duration", "45s"),
            "fulfilled_prompts": meta.get("fulfilled_prompts", 0),
            "tags": tags,
        }

    return {
        "episode_id": episode_id,
        "title": "Script",
        "content": "# Episode Script\nNo script content generated yet.",
        "score": 78,
        "status": "Draft",
        "target_duration": "45s",
        "fulfilled_prompts": 0,
        "tags": [],
    }


def save_script_content(episode_id: str, new_content: str) -> bool:
    ep_dir = _locate_episode_dir(episode_id)
    if ep_dir:
        (ep_dir / "script.md").write_text(new_content, encoding="utf-8")
        tags = extract_tags_from_markdown(new_content)
        dur_m = re.search(r"^Target Duration:\s*(.+)$", new_content or "", re.M | re.I)
        with DATA_LOCK:
            episodes = read_json(EPISODES_FILE, [])
            if isinstance(episodes, list):
                for ep in episodes:
                    if ep.get("id") == episode_id:
                        if tags:
                            ep["tags"] = tags
                        if dur_m:
                            ep["target_duration"] = dur_m.group(1).strip()
                        write_json_atomic(ep_dir / "meta.json", ep)
                        break
                write_json_atomic(EPISODES_FILE, episodes)
        return True
    return False


def _is_real_key(val: str) -> bool:
    cleaned = (val or "").strip()
    if not cleaned or len(cleaned) < 12:
        return False
    low = cleaned.lower()
    return not (low.startswith(("your_", "your-", "paste_", "insert_", "<", "xxx")) or low.endswith("_here"))


_GEMINI_LOCK = threading.RLock()
_GEMINI_MODELS_CACHE: Dict[str, Any] = {"models": [], "ts": 0.0}
_RETIRED_GEMINI_MODELS: set = set()


def _model_rank_key(name: str) -> Tuple[float, int, int]:
    low = name.lower()
    m = re.search(r"gemini-(\d+(?:\.\d+)?)", low)
    ver = float(m.group(1)) if m else 0.0
    if "flash-latest" in low:
        ver = max(ver, 3.45)
    elif "pro-latest" in low:
        ver = max(ver, 3.25)
    tier = 2 if ("flash" in low and "lite" not in low) else (1 if "lite" in low else 0)
    stable = 0 if ("exp" in low or "preview" in low) else 1
    return (ver, tier, stable)


def _discover_gemini_models(gemini_key: str) -> List[str]:
    """Query Google AI Studio /v1beta/models and rank active Gemini 3.x / latest text models first."""
    import time
    now_ts = time.time()
    with _GEMINI_LOCK:
        if _GEMINI_MODELS_CACHE["models"] and (now_ts - _GEMINI_MODELS_CACHE["ts"]) < 900:
            return [m for m in _GEMINI_MODELS_CACHE["models"] if m not in _RETIRED_GEMINI_MODELS]

    discovered: List[str] = []
    try:
        resp = requests.get(
            "https://generativelanguage.googleapis.com/v1beta/models",
            params={"key": gemini_key},
            timeout=12,
        )
        if resp.ok:
            with _GEMINI_LOCK:
                retired_snap = set(_RETIRED_GEMINI_MODELS)
            for m in resp.json().get("models", []):
                methods = m.get("supportedGenerationMethods") or []
                name = str(m.get("name") or "").replace("models/", "")
                low = name.lower()
                if "generateContent" not in methods or "gemini" not in low:
                    continue
                if any(bad in low for bad in ("tts", "image", "audio", "embedding", "aqa", "robotics", "computer-use", "deep-research", "customtools")):
                    continue
                if name not in retired_snap:
                    discovered.append(name)
    except Exception:
        pass

    discovered.sort(key=_model_rank_key, reverse=True)
    if not discovered:
        discovered = ["gemini-3-flash-preview", "gemini-flash-latest", "gemini-3.1-flash-lite-preview", "gemini-pro-latest"]

    with _GEMINI_LOCK:
        _GEMINI_MODELS_CACHE["models"] = discovered[:10]
        _GEMINI_MODELS_CACHE["ts"] = now_ts
        return [m for m in _GEMINI_MODELS_CACHE["models"] if m not in _RETIRED_GEMINI_MODELS]


def call_gemini_text(gemini_key: str, prompt: str) -> Tuple[Optional[str], Optional[str], str]:
    """Try live-discovered Gemini text models in priority order with 503 retry & 404 retirement."""
    import time
    models_to_try = _discover_gemini_models(gemini_key)
    errors: List[str] = []
    for model_name in models_to_try:
        attempts = 2
        for attempt in range(attempts):
            try:
                resp = requests.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent",
                    params={"key": gemini_key},
                    json={"contents": [{"parts": [{"text": prompt}]}]},
                    timeout=35,
                )
                if resp.status_code == 404:
                    with _GEMINI_LOCK:
                        _RETIRED_GEMINI_MODELS.add(model_name)
                    errors.append(f"{model_name} HTTP 404 (retired)")
                    break
                if resp.status_code in (503, 429) and attempt == 0:
                    time.sleep(1.5)
                    continue
                if not resp.ok:
                    errors.append(f"{model_name} HTTP {resp.status_code}: {resp.text[:140]}")
                    break
                data = resp.json()
                cand = (
                    data.get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [{}])[0]
                    .get("text", "")
                ).strip()
                cand = re.sub(r"^```(?:markdown|md)?\s*|\s*```$", "", cand, flags=re.I).strip()
                if cand:
                    return cand, model_name, ""
                errors.append(f"{model_name}: empty candidate text")
                break
            except Exception as e:
                errors.append(f"{model_name}: {str(e)[:100]}")
                break
    return None, None, " | ".join(errors[:4])


def parse_target_duration_seconds(target_duration: str) -> int:
    """Parse duration strings like '45s', '90s', '2 min', '3m', '2:30' into total seconds."""
    raw = str(target_duration or "45s").strip().lower()
    mm_ss = re.search(r"(\d+)\s*:\s*(\d{1,2})", raw)
    if mm_ss:
        return max(15, int(mm_ss.group(1)) * 60 + int(mm_ss.group(2)))
    min_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:min|mins|minute|minutes|m)\b", raw)
    if min_match:
        return max(15, int(round(float(min_match.group(1)) * 60)))
    sec_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:sec|secs|second|seconds|s)?\b", raw)
    if sec_match:
        val = float(sec_match.group(1))
        # Plain small integers 1..5 are treated as seconds unless unit said min, keep >=15s
        return max(15, int(round(val)))
    return 45


def plan_scenes_for_duration(target_duration: str) -> Dict[str, Any]:
    """Calculate recommended scene count and pacing specs dynamically from target duration."""
    sec = parse_target_duration_seconds(target_duration)
    if sec <= 35:
        scene_count = 4
    elif sec <= 55:
        scene_count = 5
    elif sec <= 75:
        scene_count = 7
    elif sec <= 105:
        scene_count = 10
    else:
        # 2-3+ min full videos: roughly 1 scene per 9-10 seconds (12-18+ scenes)
        scene_count = min(24, max(11, round(sec / 10)))

    avg_sec = max(5, round(sec / scene_count))
    avg_words = max(12, min(28, round(avg_sec * 2.3)))
    format_label = "YouTube Short (9:16 vertical)" if sec <= 60 else "Full YouTube Video"
    return {
        "seconds": sec,
        "scene_count": scene_count,
        "avg_sec_per_scene": avg_sec,
        "avg_words_per_scene": avg_words,
        "format_label": format_label,
    }


def build_dynamic_scene_skeleton(scene_count: int) -> str:
    """Build a dynamic Markdown scene structure example for Hook + Scene 1..N."""
    blocks = [
        "## Hook\n[ON SCREEN: ...]\nVoice: \"...\"\nDelivery: [...]"
    ]
    inner_count = max(1, scene_count - 1)
    for idx in range(1, inner_count + 1):
        if idx == inner_count:
            label = f"## Scene {idx} — Ending & Takeaway"
        elif idx == 1:
            label = "## Scene 1 — Setup"
        elif idx == inner_count - 1:
            label = f"## Scene {idx} — Big Reveal"
        else:
            label = f"## Scene {idx} — Next Part"
        blocks.append(f"{label}\n[ON SCREEN: ...]\nVoice: \"...\"\nDelivery: [...]")
    return "\n\n".join(blocks)


def generate_script_with_gemini(
    episode_id: str,
    current_markdown: str = "",
    instruction: str = "",
    target_duration: Optional[str] = None,
) -> Dict[str, Any]:
    """Rewrite or generate a dynamic scene-by-scene script via Gemini API (or return copyable Pro prompt)."""
    ep_dir = _locate_episode_dir(episode_id)
    meta: Dict[str, Any] = {}
    if ep_dir and (ep_dir / "meta.json").exists():
        try:
            meta = json.loads((ep_dir / "meta.json").read_text(encoding="utf-8"))
        except Exception:
            meta = {}

    voice_rules = VOICE_MD_FILE.read_text(encoding="utf-8").strip()[:2600] if VOICE_MD_FILE.exists() else "Warm storyteller tone."
    source_md = (current_markdown or ((ep_dir / "script.md").read_text(encoding="utf-8") if (ep_dir and (ep_dir / "script.md").exists()) else "")).strip()

    title = meta.get("title", episode_id)
    topic = meta.get("topic", title)
    angle = meta.get("angle", "")
    dur_str = (target_duration or meta.get("target_duration") or "45s").strip()
    plan = plan_scenes_for_duration(dur_str)
    audio_cue = meta.get("audio_cue", "Original Narration")
    extra_dir = instruction.strip() or "Write vivid, clear camera shots inside every [ON SCREEN: ...] tag and craft a strong opening hook."
    scene_skeleton = build_dynamic_scene_skeleton(plan["scene_count"])

    prompt = f"""Rewrite and improve this {plan['format_label']} script into {plan['scene_count']} engaging spoken scenes matching the target duration ({dur_str}).

[EPISODE CONTEXT]
- Episode: {episode_id} — {title}
- Topic: {topic}
- Angle: {angle}
- Target Duration: {dur_str} (~{plan['seconds']}s total, plan {plan['scene_count']} scenes at ~{plan['avg_sec_per_scene']}s / ~{plan['avg_words_per_scene']} words each)
- Audio / Song Cue: {audio_cue}
- Direction: {extra_dir}

[CHANNEL VOICE RULES (.agents/youtube/voice.md)]
{voice_rules}

[CURRENT SCRIPT DRAFT]
{source_md or f"(Empty draft — build {plan['scene_count']} scenes matching {dur_str} from topic & angle above.)"}

[QUALITY RULES — CRITICAL]
1. NEVER use boring eye-level clichés (BANNED: "person sitting at desk looking at screen", generic medium shots, or two consecutive scenes with the same framing). Inside EVERY [ON SCREEN: ...], pair an arresting, unexpected VISUAL METAPHOR with a distinct camera lens/angle that changes every scene (e.g., 16mm fisheye Dutch-tilt POV -> 90° bird's-eye overhead diorama -> over-the-shoulder shadow framing -> 14mm worm's-eye hero low-angle -> extreme macro texture detail -> backlit silhouette / split contrast) plus bold dual-tone lighting & motion. Make ## Hook's visual a high-CTR scroll-stopper with clean breathing space near the upper third for a cover thumbnail.
2. Generate ALL {plan['scene_count']} scenes cleanly (## Hook + Scene 1 through Scene {plan['scene_count'] - 1}) so the spoken runtime naturally fits ~{plan['seconds']} seconds.
3. Make the ## Hook spoken Voice line strong (target 72+): speak directly to the viewer ("you"/"your") in the first 6 words, use a specific detail or contrast, raise clear stakes, keep it 9–20 words, and NEVER spoil the ending early.
4. No banned cliches, no boring filler, no subscribe pitches.
5. Include a rich `Tags:` line in the header with 15–20 high-reach YouTube SEO tags (comma-separated, mixing broad discovery terms, niche topic phrases, audience intent searches, and format tags like Shorts/storytelling/trending) so the video reaches a wide relevant audience.

[OUTPUT FORMAT — RETURN ONLY MARKDOWN MATCHING THIS {plan['scene_count']}-SCENE STRUCTURE]
# {title}
Topic: {topic}
Angle: {angle}
Target Duration: {dur_str}
Audio Track: {audio_cue}
Tags: <15-20 comma-separated high-reach YouTube SEO tags tailored to topic, niche, and broad viewer search>

{scene_skeleton}
"""

    email_service._load_env_vars()
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not _is_real_key(gemini_key):
        return {
            "status": "prompt_only",
            "gemini_prompt": prompt,
            "message": "GEMINI_API_KEY not set in .env — copied Gemini prompt for manual paste.",
        }

    cand, used_model, err_summary = call_gemini_text(gemini_key, prompt)
    if cand and re.search(r"^#{1,3}\s+.*(?:hook|scene)", cand, re.I | re.M):
        hook_m = re.search(r"#{1,3}\s*.*hook[\s\S]*?(?:Voice|Dialogue|Spoken):\s*\"?([^\n\"]+)", cand, re.I)
        hook_res = run_hookscore(hook_m.group(1).strip(), episode_id=episode_id) if hook_m else None
        return {
            "status": "generated",
            "script_markdown": cand + "\n",
            "hook_result": hook_res,
            "engine": used_model,
            "gemini_prompt": prompt,
            "planned_scenes": plan["scene_count"],
            "message": f"Draft generated via {used_model} ({plan['scene_count']} scenes) — review and save!",
        }

    return {
        "status": "prompt_only",
        "gemini_prompt": prompt,
        "message": f"Gemini API fallback ({err_summary or 'format mismatch'}) — copied prompt instead.",
    }


def ai_refine_episode_with_gemini(
    episode_id: str,
    user_message: str,
    current_markdown: str = "",
    target_duration: Optional[str] = None,
    history: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    """Interactive Gemini assistant to answer questions, fix missing details, or rewrite scenes/prompts."""
    msg = (user_message or "").strip()
    if not msg:
        raise ValueError("Type a message or question for Gemini first.")

    ep_dir = _locate_episode_dir(episode_id)
    meta: Dict[str, Any] = {}
    if ep_dir and (ep_dir / "meta.json").exists():
        try:
            meta = json.loads((ep_dir / "meta.json").read_text(encoding="utf-8"))
        except Exception:
            meta = {}

    voice_rules = VOICE_MD_FILE.read_text(encoding="utf-8").strip()[:2000] if VOICE_MD_FILE.exists() else "Warm storyteller tone."
    source_md = (current_markdown or ((ep_dir / "script.md").read_text(encoding="utf-8") if (ep_dir and (ep_dir / "script.md").exists()) else "")).strip()
    dur_str = (target_duration or meta.get("target_duration") or "45s").strip()
    plan = plan_scenes_for_duration(dur_str)

    # Include current extracted prompts so Gemini sees exact image/video/voice prompts too
    prompt_summary_lines: List[str] = []
    prompts_file = DATA_DIR / "prompts.json"
    if prompts_file.exists():
        ep_prompts = [p for p in read_json(prompts_file, []) if p.get("episode_id") == episode_id]
        for p in ep_prompts[:40]:
            ptype = str(p.get("type") or "").upper()
            scene = str(p.get("scene") or "")
            ptext = str(p.get("prompt_text") or "").replace("\n", " ")[:220]
            prompt_summary_lines.append(f"- [{ptype}] {scene}: {ptext}")

    hist_lines: List[str] = []
    for turn in (history or [])[-6:]:
        if not isinstance(turn, dict):
            continue
        role = "Creator" if turn.get("role") == "user" else "Gemini"
        t_text = str(turn.get("text") or "").strip()[:450]
        if t_text:
            hist_lines.append(f"{role}: {t_text}")

    full_prompt = f"""You are a helpful YouTube Video & Shorts Script/Prompt Assistant for this project.
Answer the creator's question clearly in simple everyday English.
If the creator asks to add, edit, expand, or fix scenes, visuals ([ON SCREEN: ...]), dialogue (Voice:), duration, or SEO reach tags (`Tags:`), provide the FULL updated Markdown script (including an improved `Tags:` line with 15–20 high-reach YouTube tags) as well.
When writing or upgrading visuals ([ON SCREEN: ...]), NEVER repeat the same boring eye-level shot: invent fresh, scroll-stopping visual metaphors and rotate bold camera angles every scene (16mm fisheye POV, 90° overhead bird's-eye, worm's-eye low angle, over-the-shoulder silhouette, extreme macro cutaway, 50/50 split contrast) with striking dual-tone lighting.

[EPISODE DETAILS]
- Episode: {episode_id} — {meta.get('title', episode_id)}
- Topic: {meta.get('topic', '')}
- Angle: {meta.get('angle', '')}
- Target Duration: {dur_str} (Recommended scenes: ~{plan['scene_count']} scenes, ~{plan['avg_sec_per_scene']}s each)
- Audio Cue: {meta.get('audio_cue', 'Original Narration')}

[CHANNEL VOICE RULES]
{voice_rules}

[CURRENT SCRIPT MARKDOWN]
{source_md or '(Empty)'}

[CURRENT EXTRACTED MEDIA PROMPTS]
{chr(10).join(prompt_summary_lines) if prompt_summary_lines else '(No prompts extracted yet)'}

[RECENT CHAT HISTORY]
{chr(10).join(hist_lines) if hist_lines else '(First message)'}

[CREATOR MESSAGE / REQUEST]
{msg}

[RESPONSE FORMAT — RETURN VALID JSON ONLY]
{{
  "reply": "Clear, simple answer or explanation of what you changed (use plain words).",
  "updated_script_markdown": "FULL updated Markdown script (starting with # Title and using ## Hook / ## Scene 1 ... with [ON SCREEN: ...], Voice: ..., Delivery: ...), OR null if the creator only asked a question without needing script edits."
}}
"""

    email_service._load_env_vars()
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not _is_real_key(gemini_key):
        return {
            "status": "prompt_only",
            "reply": "GEMINI_API_KEY is not set in .env yet — copy this full context prompt to paste into Gemini.",
            "updated_script_markdown": None,
            "gemini_prompt": full_prompt,
        }

    raw_text, used_model, err_summary = call_gemini_text(gemini_key, full_prompt)
    if not raw_text:
        return {
            "status": "prompt_only",
            "reply": f"Gemini did not respond ({err_summary or 'network/quota'}). You can copy the context prompt and retry.",
            "updated_script_markdown": None,
            "gemini_prompt": full_prompt,
        }

    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.I).strip()
    reply_text = ""
    updated_md = None
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            reply_text = str(parsed.get("reply") or "").strip()
            raw_md = parsed.get("updated_script_markdown")
            if isinstance(raw_md, str) and raw_md.strip():
                updated_md = raw_md.strip() + "\n"
    except Exception:
        # Handle plain markdown or text fallback gracefully
        if re.search(r"^#{1,3}\s+.*(?:hook|scene)", raw_text, re.I | re.M):
            updated_md = raw_text.strip() + "\n"
            reply_text = "Updated your script scenes based on your request. Review and click Apply to Script."
        else:
            reply_text = raw_text.strip()

    return {
        "status": "success",
        "engine": used_model,
        "reply": reply_text or "Done — check the updated script draft below.",
        "updated_script_markdown": updated_md,
        "gemini_prompt": full_prompt,
    }
