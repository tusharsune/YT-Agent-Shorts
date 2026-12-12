import json
import logging
import math
import os
import random
import re
import shutil
import subprocess
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from app.services import (
    assembly_service,
    email_service,
    episode_service,
    prompt_extractor,
    script_service,
)
from app.services.json_store import DATA_LOCK, read_json, write_json_atomic

logger = logging.getLogger("yt_shorts.story_studio")

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / "data"
EPISODES_DIR = BASE_DIR / "episodes"
STORY_SERIES_FILE = DATA_DIR / "story_series.json"
PROMPTS_FILE = DATA_DIR / "prompts.json"

ALLOWED_STORY_STYLES = {
    "2d_cartoon": "Bold stylized 2D animated illustration, crisp expressive ink linework, dramatic dual-tone rim lighting, cinematic depth of field, Zack D. Films visual storytelling energy, vertical 9:16",
    "comic_pop": "High-impact modern graphic novel comic art, heavy ink chiaroscuro shadows, halftone texture accents, hyper-expressive close-ups, electric pop-color contrast, vertical 9:16",
    "minimal_vector": "Sleek editorial vector storytelling art, bold geometric silhouettes, glowing neon focal props against deep obsidian shadow, dramatic light beams, vertical 9:16",
    "anime_drama": "High-budget theatrical anime keyframe illustration, intense foreshortened camera perspective, glowing volumetric rim light, dramatic atmospheric particles, vertical 9:16",
}

CREATIVE_THUMBNAIL_ARCHETYPES = [
    ("Impossible Scale Monolith", "Tiny protagonist shot from a 14mm extreme worm's-eye angle gazing up at a towering, cracking monolithic prop bursting with light against dark storm clouds"),
    ("50/50 Torn Lightning Contrast", "Jagged electric split down the frame: cold icy desaturated failure/chaos on the left vs molten gold high-voltage victory/explosion on the right"),
    ("16mm Fisheye Glass-Shatter POV", "Ultra-close fisheye perspective of an expressive face or outstretched hand bursting straight through shattering glass shards toward the camera lens"),
    ("Surreal Physical Metaphor", "Abstract conflict turned literal—like cutting giant glowing chains with spark-flying shears, balancing on a snapping tightrope over neon abyss, or holding back a cracking floodgate of coins"),
    ("X-Ray Cutaway Anatomy Reveal", "Glowing translucent cross-section revealing hidden dramatic machinery, ticking clockwork, or volatile energy core inside a giant familiar object against deep obsidian shadow"),
    ("Noir Silhouette vs Blinding Threshold", "Stark dark figure silhouetted against blinding cyan-and-coral volumetric god-rays erupting from a half-open vault door or colossal floating portal"),
    ("Domino Avalanche Collision", "Endless towering dominoes or tidal wave of glowing red alerts/objects freezing mid-collapse an inch from one razor-sharp glowing focal object"),
]

SHOT_ANGLE_CHOREOGRAPHY = [
    "16mm extreme Dutch-tilt (20 deg) fisheye close-up with flying sparks/particles",
    "90-degree top-down bird's-eye diorama revealing sprawling chaos below",
    "Tight over-the-shoulder suspense framing peering past dark foreground silhouettes",
    "14mm worm's-eye ultra-low hero angle looking steeply upward for massive scale",
    "Extreme macro detail insert shot on a single tactile prop with razor-thin bokeh",
    "Symmetrical 50/50 before-vs-after split-panel visual contrast",
    "Dramatic backlit noir silhouette pierced by stark volumetric god-rays",
    "Translucent X-ray cutaway view exposing hidden inner mechanics",
    "Dynamic three-quarter tracking whip-pan motion frame with crisp speed trails",
    "Sweeping high-contrast wide pull-back reveal with bold negative space",
]


def _creative_visual_brief() -> str:
    picked_thumbs = random.sample(CREATIVE_THUMBNAIL_ARCHETYPES, k=min(3, len(CREATIVE_THUMBNAIL_ARCHETYPES)))
    angles_sample = random.sample(SHOT_ANGLE_CHOREOGRAPHY, k=min(6, len(SHOT_ANGLE_CHOREOGRAPHY)))
    thumb_lines = "\n".join(f"   - {name}: {desc}" for name, desc in picked_thumbs)
    angle_lines = " | ".join(angles_sample)
    return (
        "CREATIVE IMAGE & THUMBNAIL IDEOLOGY RULES (MANDATORY FOR GPT/IMAGEN SCROLL-STOPPING QUALITY):\n"
        "- NEVER write lazy, repetitive medium shots (BANNED: 'looking at phone/laptop at a desk', 'standing smiling normally', or two scenes using the same angle).\n"
        "- Translate invisible facts (traffic, growth, crash, rejection, revenue, betrayal, speed) into SURREAL TANGIBLE VISUAL METAPHORS (cracking dams, burning bridges, ticking vaults, towering dominoes, glowing scissors, collapsing glass bridges).\n"
        f"- Rotate camera geometry on EVERY consecutive beat (never repeat framing back-to-back): {angle_lines}.\n"
        "- Every prompt MUST include: (1) exact camera lens/angle, (2) bold tactile metaphor & expressive emotion, (3) dual-tone complementary lighting contrast (e.g. ice blue vs ember orange, deep obsidian vs neon emerald/gold), (4) vertical 9:16 depth (foreground prop blur -> sharp hero subject -> moody backdrop).\n"
        "- For EVERY `thumbnail_prompt`: invent a completely DIFFERENT viral YouTube cover concept per Part using fresh high-CTR archetypes like:\n"
        f"{thumb_lines}\n"
        "  Reserve clean dark/uncluttered NEGATIVE SPACE in the upper or lower 25% where `thumbnail_text` pops clearly, keep max 2-3 giant readable focal objects, NO tiny cluttered UI text."
    )

STORY_CATEGORIES = (
    "Tech & Apps",
    "Business & Money",
    "AI & Coding",
    "Science & Facts",
    "History & Mystery",
    "Motivation & Life",
    "Other",
)


def infer_story_category(topic: str, angle: str = "") -> str:
    txt = f"{topic or ''} {angle or ''}".lower()
    if re.search(r"\b(ai|gpt|chatgpt|gemini|claude|llm|coding|python|software|robot|algorithm|neural)\b", txt):
        return "AI & Coding"
    if re.search(r"\b(whatsapp|instagram|zomato|swiggy|upi|youtube|netflix|google|apple|iphone|facebook|meta|twitter|app|tech|uber|amazon|tesla|spotify|paytm|flipkart)\b", txt):
        return "Tech & Apps"
    if re.search(r"\b(billion|million|crore|lakh|startup|company|money|stock|bank|ceo|business|wealth|rich|market|founder|deal|profit|revenue)\b", txt):
        return "Business & Money"
    if re.search(r"\b(space|nasa|planet|physics|biology|brain|body|science|earth|quantum|ocean|human|health|universe)\b", txt):
        return "Science & Facts"
    if re.search(r"\b(history|war|ancient|secret|mystery|crime|king|empire|19\d\d|18\d\d|true story)\b", txt):
        return "History & Mystery"
    if re.search(r"\b(habit|mind|success|life|discipline|psychology|focus|mindset|motivation)\b", txt):
        return "Motivation & Life"
    return "Other"

MOTION_ROTATION = ("zoom_in", "pan_lr", "zoom_out", "pan_rl")

XFADE_PRESETS = {
    "dynamic": ["smoothleft", "zoomin", "wipeleft", "fade", "slideright", "fadewhite"],
    "slide": ["smoothleft", "slideright"],
    "zoom": ["zoomin", "fade"],
    "wipe": ["wipeleft", "wiperight"],
    "fade": ["fade"],
    "flash": ["fadewhite", "fade"],
}


def _now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _natural_sort_key(text: str) -> List[Any]:
    return [int(tok) if tok.isdigit() else tok.lower() for tok in re.split(r"(\d+)", str(text or ""))]


def _get_series_list() -> List[Dict[str, Any]]:
    with DATA_LOCK:
        items = read_json(STORY_SERIES_FILE, [])
        return items if isinstance(items, list) else []


def _save_series_list(items: List[Dict[str, Any]]) -> None:
    with DATA_LOCK:
        write_json_atomic(STORY_SERIES_FILE, items)


def _locate_ep_folder(episode_id: str, title_hint: str = "") -> Path:
    found = assembly_service._find_episode_dir(episode_id)
    if found:
        (found / "media").mkdir(parents=True, exist_ok=True)
        return found
    return prompt_extractor.ensure_episode_folder(episode_id, title_hint or episode_id)


def _story_config_path(episode_id: str) -> Path:
    return _locate_ep_folder(episode_id) / "story_config.json"


def _default_story_config() -> Dict[str, Any]:
    return {
        "ordered_images": [],
        "full_voice_file": None,
        "thumbnail_file": None,
        "use_cover_frame": True,
        "transition_style": "dynamic",
        "transition_duration": 0.35,
        "motion_mode": "auto_mix",
        "timing_mode": "auto_voice",
        "slide_seconds": 2.6,
        "captions_enabled": True,
        "caption_style": "pop",
        "caption_position": "safe",
        "caption_x_pct": 50.0,
        "caption_y_pct": 60.0,
        "caption_size_pct": 100,
        "caption_box_opacity": 0.48,
        "logo_enabled": True,
        "logo_pos": "top-right",
        "logo_x_pct": 88.0,
        "logo_y_pct": 8.0,
        "logo_size_pct": 14.0,
        "logo_opacity": 0.88,
        "trim_silence": True,
        "sfx_enabled": True,
        "caption_script": "",
        "end_card_text": "",
        "aspect_ratio": "9:16",
    }


def _normalize_story_visual_fields(cfg: Dict[str, Any]) -> Dict[str, Any]:
    def _num(val: Any, default: float, lo: float, hi: float) -> float:
        try:
            if val is None or str(val).strip() == "":
                return default
            return round(max(lo, min(hi, float(val))), 2)
        except Exception:
            return default

    if cfg.get("transition_style") not in XFADE_PRESETS:
        cfg["transition_style"] = "dynamic"
    if cfg.get("caption_style") not in ("pop", "classic", "coral"):
        cfg["caption_style"] = "pop"
    cap_pos = str(cfg.get("caption_position") or "safe").strip().lower()
    if cap_pos not in (*CAPTION_Y_PCT_PRESETS.keys(), "custom"):
        cap_pos = "safe"
    cfg["caption_position"] = cap_pos
    cfg["caption_x_pct"] = _num(cfg.get("caption_x_pct"), 50.0, 10.0, 90.0)
    cfg["caption_y_pct"] = _num(
        cfg.get("caption_y_pct"),
        CAPTION_Y_PCT_PRESETS.get(cap_pos, 60.0),
        8.0,
        90.0,
    )
    cfg["caption_size_pct"] = int(round(_num(cfg.get("caption_size_pct"), 100.0, 60.0, 150.0)))
    default_box = 0.0 if cfg["caption_style"] == "classic" else (0.90 if cfg["caption_style"] == "coral" else 0.48)
    cfg["caption_box_opacity"] = _num(cfg.get("caption_box_opacity"), default_box, 0.0, 0.95)

    logo_pos = str(cfg.get("logo_pos") or "top-right").strip().lower()
    if logo_pos not in (*STORY_LOGO_POS_XY.keys(), "custom"):
        logo_pos = "top-right"
    cfg["logo_pos"] = logo_pos
    def_lx, def_ly = STORY_LOGO_POS_XY.get(logo_pos, (88.0, 8.0))
    cfg["logo_x_pct"] = _num(cfg.get("logo_x_pct"), def_lx, 5.0, 95.0)
    cfg["logo_y_pct"] = _num(cfg.get("logo_y_pct"), def_ly, 5.0, 95.0)
    cfg["logo_size_pct"] = _num(cfg.get("logo_size_pct"), 14.0, 8.0, 35.0)
    cfg["logo_opacity"] = _num(cfg.get("logo_opacity"), 0.88, 0.15, 1.0)
    cfg["logo_enabled"] = bool(cfg.get("logo_enabled", True))
    cfg["transition_duration"] = _num(cfg.get("transition_duration"), 0.35, 0.15, 0.7)
    cfg["slide_seconds"] = _num(cfg.get("slide_seconds"), 2.6, 1.4, 8.0)
    cfg["use_cover_frame"] = bool(cfg.get("use_cover_frame", True))
    cfg["captions_enabled"] = bool(cfg.get("captions_enabled", True))
    cfg["trim_silence"] = bool(cfg.get("trim_silence", True))
    cfg["sfx_enabled"] = bool(cfg.get("sfx_enabled", True))
    return cfg


def get_episode_story_config(episode_id: str) -> Dict[str, Any]:
    cfg_path = _story_config_path(episode_id)
    raw = read_json(cfg_path, {})
    cfg = _default_story_config()
    if isinstance(raw, dict):
        cfg.update(raw)
        if "caption_position" in raw and "caption_y_pct" not in raw:
            cfg["caption_y_pct"] = CAPTION_Y_PCT_PRESETS.get(str(raw["caption_position"]).lower(), 60.0)
        if "logo_pos" in raw and ("logo_x_pct" not in raw or "logo_y_pct" not in raw):
            lx, ly = STORY_LOGO_POS_XY.get(str(raw["logo_pos"]).lower(), (88.0, 8.0))
            if "logo_x_pct" not in raw:
                cfg["logo_x_pct"] = lx
            if "logo_y_pct" not in raw:
                cfg["logo_y_pct"] = ly
        if raw.get("caption_style") == "classic" and "caption_box_opacity" not in raw:
            cfg["caption_box_opacity"] = 0.0
    _normalize_story_visual_fields(cfg)

    ep_dir = _locate_ep_folder(episode_id)
    media_dir = ep_dir / "media"
    existing_imgs = {}
    existing_audio = []
    thumb_candidate = None
    if media_dir.exists():
        for f in sorted(media_dir.iterdir(), key=lambda p: _natural_sort_key(p.name)):
            if not f.is_file():
                continue
            ext = f.suffix.lower()
            low = f.name.lower()
            if ext in assembly_service.IMAGE_EXTS:
                if "thumb" in low or "cover" in low:
                    if not thumb_candidate:
                        thumb_candidate = f.name
                else:
                    existing_imgs[f.name] = f
            elif ext in assembly_service.AUDIO_EXTS:
                existing_audio.append(f.name)

    ordered = [fn for fn in (cfg.get("ordered_images") or []) if fn in existing_imgs]
    for fn in existing_imgs:
        if fn not in ordered:
            ordered.append(fn)
    cfg["ordered_images"] = ordered

    if cfg.get("thumbnail_file") and not (media_dir / str(cfg["thumbnail_file"])).exists():
        cfg["thumbnail_file"] = None
    if not cfg.get("thumbnail_file") and thumb_candidate:
        cfg["thumbnail_file"] = thumb_candidate

    if cfg.get("full_voice_file") and not (media_dir / str(cfg["full_voice_file"])).exists():
        cfg["full_voice_file"] = None
    if not cfg.get("full_voice_file"):
        preferred = [n for n in existing_audio if "full_voice" in n.lower()]
        if preferred:
            cfg["full_voice_file"] = preferred[0]
        elif len(existing_audio) == 1:
            cfg["full_voice_file"] = existing_audio[0]

    if not str(cfg.get("caption_script") or "").strip():
        script_info = script_service.get_script_by_episode_id(episode_id)
        cfg["caption_script"] = _extract_clean_narration(script_info.get("content") or "")

    return cfg


def save_episode_story_config(episode_id: str, updates: Dict[str, Any]) -> Dict[str, Any]:
    cfg = get_episode_story_config(episode_id)
    for k in (
        "ordered_images",
        "full_voice_file",
        "thumbnail_file",
        "use_cover_frame",
        "transition_style",
        "transition_duration",
        "motion_mode",
        "timing_mode",
        "slide_seconds",
        "captions_enabled",
        "caption_style",
        "caption_position",
        "caption_x_pct",
        "caption_y_pct",
        "caption_size_pct",
        "caption_box_opacity",
        "logo_enabled",
        "logo_pos",
        "logo_x_pct",
        "logo_y_pct",
        "logo_size_pct",
        "logo_opacity",
        "trim_silence",
        "sfx_enabled",
        "caption_script",
        "end_card_text",
        "aspect_ratio",
    ):
        if k in updates and updates[k] is not None:
            cfg[k] = updates[k]

    if "caption_position" in updates and "caption_y_pct" not in updates:
        cp = str(updates["caption_position"]).lower()
        if cp in CAPTION_Y_PCT_PRESETS:
            cfg["caption_x_pct"] = 50.0
            cfg["caption_y_pct"] = CAPTION_Y_PCT_PRESETS[cp]
    elif ("caption_x_pct" in updates or "caption_y_pct" in updates) and "caption_position" not in updates:
        cfg["caption_position"] = "custom"

    if "caption_style" in updates and "caption_box_opacity" not in updates:
        cs = str(updates["caption_style"]).lower()
        if cs == "classic":
            cfg["caption_box_opacity"] = 0.0
        elif cs == "coral":
            cfg["caption_box_opacity"] = 0.90
        elif cs == "pop" and float(cfg.get("caption_box_opacity") or 0.0) <= 0.02:
            cfg["caption_box_opacity"] = 0.48

    if "logo_pos" in updates and "logo_x_pct" not in updates and "logo_y_pct" not in updates:
        lp = str(updates["logo_pos"]).lower()
        if lp in STORY_LOGO_POS_XY:
            cfg["logo_x_pct"], cfg["logo_y_pct"] = STORY_LOGO_POS_XY[lp]
    elif ("logo_x_pct" in updates or "logo_y_pct" in updates) and "logo_pos" not in updates:
        cfg["logo_pos"] = "custom"

    _normalize_story_visual_fields(cfg)
    write_json_atomic(_story_config_path(episode_id), cfg)
    return cfg


def _extract_clean_narration(script_md: str) -> str:
    """Pull spoken Voice lines out of markdown script cleanly for captions & reading."""
    lines = []
    for raw in (script_md or "").splitlines():
        s = raw.strip()
        m = re.match(r"^(?:Voice|Narration|Spoken)\s*:\s*(.+)$", s, re.I)
        if m:
            txt = m.group(1).strip().strip('"').strip("'")
            if txt:
                lines.append(txt)
    return " ".join(lines).strip()


def _extract_json_block(raw_text: str) -> Optional[Dict[str, Any]]:
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", (raw_text or "").strip(), flags=re.I).strip()
    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass
    m = re.search(r"\{.*\}", cleaned, re.S)
    if m:
        try:
            obj = json.loads(m.group(0))
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    return None


def _read_channel_voice_rules() -> str:
    try:
        if script_service.VOICE_MD_FILE.exists():
            return script_service.VOICE_MD_FILE.read_text(encoding="utf-8").strip()[:700]
    except Exception:
        pass
    return ""


def _clean_tags_list(raw_tags: Any, topic: str, p_num: int) -> List[str]:
    clean_topic = re.sub(r"[^A-Za-z0-9 ]", "", topic or "").strip()
    slug_tag = clean_topic.replace(" ", "")
    out: List[str] = []
    seen = set()

    def _add(tag: str) -> None:
        t = re.sub(r"\s+", " ", str(tag or "").strip().lstrip("#"))
        if not t or len(t) > 40:
            return
        k = t.lower()
        if k not in seen:
            seen.add(k)
            out.append(t)

    if isinstance(raw_tags, str):
        items = [x.strip() for x in raw_tags.split(",")]
    elif isinstance(raw_tags, (list, tuple)):
        items = list(raw_tags)
    else:
        items = []

    _add("Shorts")
    for item in items:
        _add(item)
    for extra in (
        clean_topic,
        f"{clean_topic} story",
        f"how {clean_topic} was built",
        slug_tag,
        "YouTubeShorts",
        "Storytime",
        "TechStory",
        "StartupStory",
        "BusinessStory",
        "CaseStudy",
        "DidYouKnow",
        "UntoldStory",
        "AnimatedStory",
        "FactShorts",
        "IndiaTech",
        "FounderStory",
        f"Part{p_num}",
    ):
        if len(out) >= 18:
            break
        if extra.strip():
            _add(extra)
    return out[:20]


def _score_title_variants(candidates: List[str], thumb_text: str, fallback_title: str) -> List[Dict[str, Any]]:
    uniq: List[str] = []
    seen = set()
    for c in list(candidates or []) + [fallback_title]:
        txt = re.sub(r"\s+", " ", str(c or "").strip())[:68]
        if not txt:
            continue
        k = txt.lower()
        if k not in seen:
            seen.add(k)
            uniq.append(txt)
        if len(uniq) >= 3:
            break

    scored: List[Dict[str, Any]] = []
    for cand in uniq:
        res = script_service.run_title_linter(cand, thumb_text)
        scored.append({
            "title": cand,
            "score": int(res.get("score") or 75),
            "issues": res.get("issues") or [],
            "good": res.get("good") or [],
        })
    scored.sort(key=lambda x: x["score"], reverse=True)
    return scored


def _fallback_series_blueprint(
    topic: str,
    style_key: str,
    style_desc: str,
    target_duration: str,
    forced_parts: int = 0,
    custom_angle: str = "",
) -> Dict[str, Any]:
    part_count = forced_parts if forced_parts in (1, 2, 3) else 2
    clean_topic = topic.strip() or "This Viral App"
    angle = custom_angle.strip() or f"The crazy untold origin & billion-dollar pivot behind {clean_topic}"
    character_sheet = (
        f"Recurring young founder character in mint hoodie, round glasses, expressive wide eyes, "
        f"consistent cartoon ink proportions across every frame"
    )

    parts: List[Dict[str, Any]] = []
    for p_num in range(1, part_count + 1):
        is_last = p_num == part_count
        if p_num == 1:
            part_sub = "The Hidden Beginning"
            thumb_text = "ALMOST FAILED?!"
            cliff = "Then one crazy mistake changed everything — watch Part 2." if not is_last else "And that is how a broken weekend idea quietly conquered the world."
            end_card = "WATCH PART 2 →" if not is_last else ""
            title_cands = [
                f"Why {clean_topic} Almost Died in Week 1",
                f"The Secret Mistake That Built {clean_topic}",
                f"How 2 Friends Built {clean_topic} (Part 1)" if part_count > 1 else f"How 2 Friends Actually Built {clean_topic}",
            ]
        elif p_num == 2:
            part_sub = "The Viral Explosion"
            thumb_text = "SERVERS CRASHED!"
            cliff = "What happened in the final 48 hours shocked everyone in Part 3." if not is_last else "That single overnight bet turned a tiny team into giants."
            end_card = "WATCH PART 3 →" if not is_last else ""
            title_cands = [
                f"The Night {clean_topic} Servers Melted Down",
                f"How {clean_topic} Exploded 100x Overnight",
                f"The Crazy Pivot Inside {clean_topic} (Part 2)",
            ]
        else:
            part_sub = "The Billion-Dollar Payoff"
            thumb_text = "1,000 CRORE DEAL!"
            cliff = "Tiny teams with ruthless focus beat tech giants every single time."
            end_card = ""
            title_cands = [
                f"The Wild Deal Behind {clean_topic}'s Empire",
                f"How {clean_topic} Turned Rejection Into Billions",
                f"The Final Twist Of {clean_topic} (Part 3)",
            ]

        scenes = [
            {
                "title": "The 2-Second Hook",
                "voice_line": f"Nobody expected {clean_topic} to survive its very first week.",
                "image_prompt": f"{style_desc}, {character_sheet}, 16mm ultra-wide Dutch-tilt fisheye close-up lunging toward shattering glass screen shards glowing in electric cyan and ember red warning sparks, razor-sharp intense eyes, vertical 9:16",
            },
            {
                "title": "Before It Blew Up",
                "voice_line": "It started as a messy prototype nobody wanted to use.",
                "image_prompt": f"{style_desc}, {character_sheet}, 90-degree overhead bird's-eye diorama looking down at a tiny island desk drowning in towering crumpled blueprint mountains under one dim warm spotlight in deep midnight blue shadows, vertical 9:16",
            },
            {
                "title": "The Breaking Point",
                "voice_line": "The original idea completely failed, forcing a radical midnight decision.",
                "image_prompt": f"{style_desc}, {character_sheet}, extreme macro foreground close-up of a cracking glowing hourglass leaking red sparks while out-of-focus silhouette paces behind stormy neon rain streaks, vertical 9:16",
            },
            {
                "title": "Cutting Everything Away",
                "voice_line": "So they deleted almost every single feature and kept just one obsession.",
                "image_prompt": f"{style_desc}, {character_sheet}, 14mm worm's-eye low-angle hero shot swinging massive glowing obsidian-and-gold shears slicing through tangled crimson chains to free one blinding golden orb overhead, vertical 9:16",
            },
            {
                "title": "Overnight Shockwave",
                "voice_line": "Within hours, thousands flooded in faster than the tiny server could handle.",
                "image_prompt": f"{style_desc}, {character_sheet}, translucent X-ray cutaway view of an overloaded white-hot metallic server heart bursting with unstoppable emerald lightning bolts while massive wave of glowing user spheres crashes over it, vertical 9:16",
            },
            {
                "title": "Cliffhanger Reveal" if not is_last else "Final Legacy",
                "voice_line": cliff,
                "image_prompt": (
                    f"{style_desc}, {character_sheet}, stark backlit obsidian silhouette standing at the edge of a blinding golden monolithic vault doorway cracking open with dramatic volumetric god-rays, vertical 9:16"
                    if not is_last
                    else f"{style_desc}, {character_sheet}, symmetrical 50/50 split contrast composition: stormy $0 alleyway left vs towering molten-gold skyscraper skyline right, holding a radiant trophy silhouette, vertical 9:16"
                ),
            },
        ]
        thumb_arch_idx = (p_num - 1) % len(CREATIVE_THUMBNAIL_ARCHETYPES)
        _, thumb_arch_desc = CREATIVE_THUMBNAIL_ARCHETYPES[thumb_arch_idx]
        tag_slug = re.sub(r"[^A-Za-z0-9]", "", clean_topic) or "Story"
        pinned = (
            f"Watch Part {p_num + 1} next! Did you know this wild twist about {clean_topic}? Comment below!"
            if not is_last
            else f"Which app or brand story should we expose next? Drop it below!"
        )
        description = (
            f"{angle}\n\n{cliff}\n\n"
            f"#Shorts #{tag_slug} #Storytime #TechStory #CaseStudy"
        )
        parts.append({
            "part_number": p_num,
            "title": title_cands[0],
            "title_variants": title_cands,
            "subtitle": part_sub,
            "thumbnail_text": thumb_text,
            "thumbnail_prompt": f"{style_desc}, {character_sheet}, high-CTR YouTube thumbnail cover for {clean_topic}: {thumb_arch_desc}, electric dual-tone rim light, crisp foreground silhouette separation, clean dark negative space in upper third for bold '{thumb_text}' headline, zero tiny clutter, vertical 9:16",
            "cliffhanger": cliff,
            "end_card_text": end_card,
            "description": description,
            "tags": _clean_tags_list([], clean_topic, p_num),
            "pinned_comment": pinned,
            "scenes": scenes,
        })

    return {
        "smart_angle": angle,
        "character_sheet": character_sheet,
        "part_count": part_count,
        "part_reason": "Split into linked parts so Part 1 hooks the origin struggle and subsequent parts deliver the viral payoff." if part_count > 1 else "Single tight high-retention Short covering the full twist cleanly.",
        "style_key": style_key,
        "target_duration": target_duration,
        "parts": parts,
    }


def _generate_series_with_gemini(
    topic: str,
    style_key: str,
    target_duration: str = "45s",
    forced_parts: int = 0,
    custom_angle: str = "",
) -> Tuple[Dict[str, Any], str]:
    style_desc = ALLOWED_STORY_STYLES.get(style_key, ALLOWED_STORY_STYLES["2d_cartoon"])
    email_service._load_env_vars()
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not script_service._is_real_key(gemini_key):
        return _fallback_series_blueprint(topic, style_key, style_desc, target_duration, forced_parts, custom_angle), "offline-fallback"

    voice_rules = _read_channel_voice_rules()
    voice_block = f"\nCHANNEL VOICE & AUDIENCE RULES:\n{voice_rules}\n" if voice_rules else ""

    parts_rule = (
        f"YOU MUST split the story into EXACTLY {forced_parts} part(s)."
        if forced_parts in (1, 2, 3)
        else "YOU MUST intelligently decide the ideal part_count (1, 2, or 3) based on how rich and dramatic the true story is — pick 2 or 3 parts whenever there are distinct dramatic twists that make strong cliffhangers, or 1 if the twist hits hardest standalone."
    )
    angle_rule = (
        f"Center the curiosity angle around: {custom_angle.strip()}"
        if custom_angle.strip()
        else "Pick the MOST shocking, curiosity-driven real fact (e.g. insane acquisition price in Crores/Billions, tiny team size, weird failed original idea, near-death crash) that makes Indian & global viewers immediately stop scrolling."
    )

    creative_brief = _creative_visual_brief()
    prompt = f"""You are a viral YouTube Shorts storytelling producer specializing in "How Famous Apps & Websites Were Actually Built & Why", told like Zack D. Films (zero fluff, huge curiosity hook in 2 seconds, fast visual beat every 2.5-3.5 seconds, intense retention).{voice_block}
Topic / App / Website: {topic.strip()}
Visual Art Style for ALL images & thumbnail: {style_desc}
Target Length per Short: {target_duration}

CRITICAL DECISIONS:
1. {angle_rule}
2. {parts_rule}
3. Define ONE crisp "character_sheet" (exact recurring mascot/protagonist look, outfit, colors, hair/glasses) and weave that EXACT character anchor into EVERY scene's image_prompt across ALL parts so the story looks unified.
4. Make Part 1 end on an intense unresolved cliffhanger pointing to Part 2 (and Part 2 into Part 3 if 3 parts). If generating ONLY 1 standalone Short, make the final spoken line ("cliffhanger") bridge grammatically back into the opening Hook for a seamless 100%+ rewatch loop!
5. Keep each title <= 55 chars, clear & curiosity-driven, NEVER duplicating words in thumbnail_text. Provide 3 distinct title options per Part in "title_variants".
6. Include ready-to-upload YouTube metadata for every Part: "description" (2 punchy hook lines + CTA + #Shorts and 3-4 hashtags), "tags" (15 to 18 SEO search keywords), and "pinned_comment" (engaging question or Part 2 teaser for the comments section).
7. Each Part MUST have 9 to 12 tight visual scenes (~7-12 spoken words per scene, so every 2.5-3.5 seconds changes image!).

{creative_brief}

Return ONLY valid raw JSON (no markdown fences, no commentary) matching this exact schema:
{{
  "smart_angle": "Concise 1-sentence shock hook angle",
  "character_sheet": "Concise visual anchor for recurring character (outfit, colors, glasses/props)",
  "part_count": 2,
  "part_reason": "1 concise sentence explaining why this part count maximizes retention",
  "parts": [
    {{
      "part_number": 1,
      "title_variants": [
        "Title Option A <= 55 chars",
        "Title Option B <= 55 chars",
        "Title Option C <= 55 chars"
      ],
      "thumbnail_text": "MAX 3 WORDS",
      "thumbnail_prompt": "Detailed 9:16 image prompt with recurring character, dramatic lighting, shock contrast visual",
      "cliffhanger": "Final hook line pointing to next part (or seamless loop line on standalone Short)",
      "end_card_text": "WATCH PART 2 -> (empty string on final part)",
      "description": "2 short curiosity lines + CTA + #Shorts #Storytime #TechStory",
      "tags": ["Shorts", "Storytime", "15-18 total relevant SEO tags"],
      "pinned_comment": "Pinned comment CTA for viewers",
      "scenes": [
        {{
          "title": "Hook Beat",
          "voice_line": "Short punchy spoken line (7-13 words, natural storytelling voice)",
          "image_prompt": "Detailed vertical 9:16 illustration prompt featuring the consistent character_sheet"
        }}
      ]
    }}
  ]
}}"""

    raw_text, model_used, err = script_service.call_gemini_text(gemini_key, prompt)
    if raw_text:
        parsed = _extract_json_block(raw_text)
        if parsed and isinstance(parsed.get("parts"), list) and parsed["parts"]:
            char_sheet = re.sub(r"\s+", " ", str(parsed.get("character_sheet") or "")).strip()[:180]
            cleaned_parts = []
            raw_parts = parsed["parts"][:3]
            if forced_parts in (1, 2, 3):
                raw_parts = raw_parts[:forced_parts]
            for idx, p in enumerate(raw_parts, start=1):
                scenes_clean = []
                for s_idx, sc in enumerate(p.get("scenes") or [], start=1):
                    v_line = re.sub(r"\s+", " ", str(sc.get("voice_line") or "")).strip()
                    i_prompt = re.sub(r"\s+", " ", str(sc.get("image_prompt") or "")).strip()
                    if char_sheet and char_sheet.lower()[:18] not in i_prompt.lower():
                        i_prompt = f"{i_prompt}, featuring {char_sheet}" if i_prompt else f"{style_desc}, {char_sheet}"
                    if v_line or i_prompt:
                        scenes_clean.append({
                            "title": str(sc.get("title") or f"Beat {s_idx}").strip()[:48],
                            "voice_line": v_line or f"Wait until you see what happened next in {topic}.",
                            "image_prompt": i_prompt or f"{style_desc}, dramatic story beat about {topic}",
                        })
                if not scenes_clean:
                    continue
                is_last = idx == len(raw_parts)
                thumb_words = " ".join(str(p.get("thumbnail_text") or "CRAZY TRUTH").split()[:3]).upper()
                raw_titles = p.get("title_variants") if isinstance(p.get("title_variants"), list) else []
                if p.get("title"):
                    raw_titles = [p.get("title"), *raw_titles]
                fallback_t = f"How {topic} Was Built (Part {idx})" if len(raw_parts) > 1 else f"How {topic} Was Actually Built"
                clean_title_cands = [re.sub(r"\s+", " ", str(t or "")).strip()[:68] for t in raw_titles if str(t or "").strip()]
                if not clean_title_cands:
                    clean_title_cands = [fallback_t]

                t_prompt = re.sub(r"\s+", " ", str(p.get("thumbnail_prompt") or f"{style_desc}, shocking viral cover art for {topic} showing {thumb_words}")).strip()
                if char_sheet and char_sheet.lower()[:18] not in t_prompt.lower():
                    t_prompt = f"{t_prompt}, featuring {char_sheet}"

                cliff = str(p.get("cliffhanger") or "").strip()
                slug_tag = re.sub(r"[^A-Za-z0-9]", "", topic) or "Story"
                default_desc = f"{str(parsed.get('smart_angle') or topic).strip()}\n\n{cliff}\n\n#Shorts #{slug_tag} #Storytime #TechStory".strip()
                default_pin = (
                    f"Part {idx + 1} is next! What surprised you most about {topic}?"
                    if not is_last
                    else f"Which app or story should we cover next? Comment below!"
                )

                cleaned_parts.append({
                    "part_number": idx,
                    "title": clean_title_cands[0],
                    "title_variants": clean_title_cands[:3],
                    "subtitle": f"Part {idx} of {len(raw_parts)}",
                    "thumbnail_text": thumb_words,
                    "thumbnail_prompt": t_prompt,
                    "cliffhanger": cliff,
                    "end_card_text": "" if is_last else str(p.get("end_card_text") or f"WATCH PART {idx + 1} →").strip()[:28],
                    "description": str(p.get("description") or default_desc).strip(),
                    "tags": _clean_tags_list(p.get("tags"), topic, idx),
                    "pinned_comment": str(p.get("pinned_comment") or default_pin).strip(),
                    "scenes": scenes_clean,
                })
            if cleaned_parts:
                return {
                    "smart_angle": str(parsed.get("smart_angle") or f"Untold viral story behind {topic}").strip(),
                    "character_sheet": char_sheet,
                    "part_count": len(cleaned_parts),
                    "part_reason": str(parsed.get("part_reason") or "Paced for peak Shorts curiosity & multi-part binge retention.").strip(),
                    "style_key": style_key,
                    "target_duration": target_duration,
                    "parts": cleaned_parts,
                }, model_used or "gemini"

    logger.warning("Gemini series generation fell back for %s: %s", topic, err)
    return _fallback_series_blueprint(topic, style_key, style_desc, target_duration, forced_parts, custom_angle), "fallback"


def create_story_series(
    topic: str,
    style_key: str = "2d_cartoon",
    target_duration: str = "45s",
    forced_parts: int = 0,
    custom_angle: str = "",
    category: str = "",
) -> Dict[str, Any]:
    """Generate a smart 1-3 part series blueprint, real linked episodes, prompts, and thumbnail prompts."""
    clean_topic = (topic or "").strip()
    if not clean_topic:
        raise ValueError("Enter an app, website, or story topic first (e.g., Instagram).")
    if style_key not in ALLOWED_STORY_STYLES:
        style_key = "2d_cartoon"

    plan, model_used = _generate_series_with_gemini(
        clean_topic,
        style_key=style_key,
        target_duration=target_duration or "45s",
        forced_parts=forced_parts,
        custom_angle=custom_angle,
    )

    clean_cat = str(category or "").strip()
    if not clean_cat or clean_cat.lower() == "auto":
        clean_cat = infer_story_category(clean_topic, plan.get("smart_angle", ""))

    series_id = f"ser_{int(time.time())}"
    created_parts: List[Dict[str, Any]] = []

    for part in plan["parts"]:
        p_num = int(part["part_number"])
        scenes = part["scenes"]
        thumb_prompt = part["thumbnail_prompt"]
        thumb_text = part["thumbnail_text"]
        fallback_title = part.get("title") or f"How {clean_topic} Was Built (Part {p_num})"
        raw_variants = part.get("title_variants") or [fallback_title]
        scored_variants = _score_title_variants(raw_variants, thumb_text, fallback_title)
        best_variant = scored_variants[0] if scored_variants else {"title": fallback_title, "score": 80, "issues": []}
        title = best_variant["title"]

        part_tags = _clean_tags_list(part.get("tags"), clean_topic, p_num)
        part_desc = str(part.get("description") or f"{plan['smart_angle']}\n\n{part['cliffhanger']}").strip()
        part_pinned = str(part.get("pinned_comment") or f"What do you think about {clean_topic}? Comment below!").strip()

        ep = episode_service.create_episode({
            "title": title,
            "topic": f"{clean_topic} — {plan['smart_angle']}",
            "angle": plan["smart_angle"],
            "target_duration": target_duration or "45s",
        })
        ep_id = ep["id"]
        ep_folder = _locate_ep_folder(ep_id, title)

        # Build clean markdown script compatible with Scripts & AI and voice narration
        md_lines = [
            f"# {title}",
            f"Series: {clean_topic} (Part {p_num} of {plan['part_count']})",
            f"Angle: {plan['smart_angle']}",
            f"Tags: {', '.join(part_tags)}",
            f"Thumbnail Concept ({thumb_text}): {thumb_prompt}",
            "",
        ]
        for s_idx, sc in enumerate(scenes, start=1):
            heading = "## Hook" if s_idx == 1 else f"## Scene {s_idx - 1} — {sc['title']}"
            md_lines.extend([
                heading,
                f"[ON SCREEN: {sc['image_prompt']}]",
                f'Voice: "{sc["voice_line"]}"',
                "Delivery: [Crisp, curious storytelling pace, tight pause on turn]",
                "",
            ])

        full_script_md = "\n".join(md_lines).strip() + "\n"
        (ep_folder / "script.md").write_text(full_script_md, encoding="utf-8")

        # Build exact prompts list for Prompts & Files + Story Studio (one image prompt per beat + 1 thumbnail prompt)
        ep_prompts: List[Dict[str, Any]] = []
        for s_idx, sc in enumerate(scenes, start=1):
            ep_prompts.append({
                "id": f"q_{ep_id}_s{s_idx}_img",
                "episode_id": ep_id,
                "episode_title": title,
                "scene": sc["title"],
                "scene_number": s_idx,
                "badge_label": f"Cartoon Beat {s_idx}",
                "target_tool": "Gemini / ImageFX",
                "model": "Image Generator (9:16)",
                "type": "image",
                "status": "pending",
                "bar_color": "bg-[#1FB6A6]",
                "status_label": "Pending beat image",
                "prompt_heading": f"Beat {s_idx} Cartoon Image Prompt",
                "prompt_text": sc["image_prompt"],
                "specs": ["Aspect: 9:16 Vertical", f"Style: {style_key}"],
                "expected_filename": f"{ep_id}_s{s_idx}_img",
                "expected_format": ".png",
                "file_path": None,
                "fulfilled_file": None,
                "voice_line": sc["voice_line"],
            })

        thumb_stem = f"{ep_id}_thumb"
        ep_prompts.append({
            "id": f"q_{ep_id}_thumb",
            "episode_id": ep_id,
            "episode_title": title,
            "scene": "Cover Thumbnail",
            "scene_number": 0,
            "badge_label": f"Thumbnail ({thumb_text})",
            "target_tool": "Gemini / ImageFX / Canva",
            "model": "High-CTR Thumbnail Cover",
            "type": "image",
            "is_thumbnail": True,
            "status": "pending",
            "bar_color": "bg-[#FF5E5B]",
            "status_label": "Pending thumbnail cover",
            "prompt_heading": f"High-CTR Thumbnail Prompt — Save as {thumb_stem}.png",
            "prompt_text": thumb_prompt,
            "specs": [f"Text Concept: {thumb_text}", f"Save As: {thumb_stem}.png"],
            "expected_filename": thumb_stem,
            "expected_format": ".png",
            "file_path": None,
            "fulfilled_file": None,
        })

        write_json_atomic(ep_folder / "prompts.json", ep_prompts)
        with DATA_LOCK:
            all_prompts = read_json(PROMPTS_FILE, [])
            if not isinstance(all_prompts, list):
                all_prompts = []
            all_prompts = [p for p in all_prompts if p.get("episode_id") != ep_id]
            all_prompts.extend(ep_prompts)
            write_json_atomic(PROMPTS_FILE, all_prompts)

        narration_text = " ".join(sc["voice_line"] for sc in scenes).strip()
        hook_score_res = script_service.run_hookscore(scenes[0]["voice_line"], episode_id=ep_id)

        episode_service.update_episode(ep_id, {
            "total_prompts": len(ep_prompts),
            "fulfilled_prompts": 0,
            "progress": 0,
            "score": int(hook_score_res.get("score") or 85),
            "tags": part_tags,
            "description": part_desc,
            "pinned_comment": part_pinned,
            "title_variants": scored_variants,
            "story_series_id": series_id,
            "story_part_number": p_num,
            "story_character_sheet": plan.get("character_sheet") or "",
            "category": clean_cat,
        })

        save_episode_story_config(ep_id, {
            "caption_script": narration_text,
            "end_card_text": part.get("end_card_text") or "",
            "use_cover_frame": True,
            "caption_style": "pop",
            "caption_position": "safe",
            "trim_silence": True,
            "sfx_enabled": True,
        })

        created_parts.append({
            "part_number": p_num,
            "episode_id": ep_id,
            "title": title,
            "title_variants": scored_variants,
            "thumbnail_text": thumb_text,
            "thumbnail_prompt": thumb_prompt,
            "thumbnail_filename": f"{thumb_stem}.png",
            "cliffhanger": part["cliffhanger"],
            "end_card_text": part.get("end_card_text") or "",
            "description": part_desc,
            "tags": part_tags,
            "pinned_comment": part_pinned,
            "narration_text": narration_text,
            "hook_score": hook_score_res.get("score"),
            "hook_band": hook_score_res.get("band") or "",
            "hook_weakest_tip": hook_score_res.get("weakest_tip") or "",
            "title_score": best_variant.get("score"),
            "title_issues": best_variant.get("issues") or [],
            "scenes": [
                {
                    "scene_number": s_idx,
                    "title": sc["title"],
                    "voice_line": sc["voice_line"],
                    "image_prompt": sc["image_prompt"],
                    "expected_filename": f"{ep_id}_s{s_idx}_img.png",
                }
                for s_idx, sc in enumerate(scenes, start=1)
            ],
        })

    record = {
        "id": series_id,
        "topic": clean_topic,
        "category": clean_cat,
        "art_style": style_key,
        "smart_angle": plan["smart_angle"],
        "character_sheet": plan.get("character_sheet") or "",
        "part_count": len(created_parts),
        "part_reason": plan["part_reason"],
        "target_duration": target_duration or "45s",
        "model_used": model_used,
        "created_at": _now_str(),
        "parts": created_parts,
    }
    items = _get_series_list()
    items.insert(0, record)
    _save_series_list(items)
    return enrich_story_series(record)


def enrich_story_series(series: Dict[str, Any]) -> Dict[str, Any]:
    """Attach live episode media, story_config, BGM & render state to each Part cleanly without dropping archived parts."""
    out = dict(series)
    out["category"] = (
        str(series.get("category") or "").strip()
        or infer_story_category(series.get("topic", ""), series.get("smart_angle", ""))
    )
    enriched_parts = []
    sorted_parts = sorted(
        series.get("parts") or [],
        key=lambda p: int(p.get("part_number") or 1),
    )
    logo_info = assembly_service.get_channel_logo_info()
    for part in sorted_parts:
        ep_id = part.get("episode_id")
        p_copy = dict(part)
        ep = episode_service.get_episode_by_id(ep_id) if ep_id else None
        if ep:
            ep_dir = _locate_ep_folder(ep_id, ep.get("title", ""))
            cfg = get_episode_story_config(ep_id)
            music_path, music_vol = assembly_service._find_episode_music(ep_id)
            p_copy["episode"] = ep
            p_copy["story_config"] = cfg
            if ep.get("title"):
                p_copy["title"] = ep["title"]
            if ep.get("description"):
                p_copy["description"] = ep["description"]
            if ep.get("tags"):
                p_copy["tags"] = ep["tags"]
            if ep.get("pinned_comment"):
                p_copy["pinned_comment"] = ep["pinned_comment"]
            if ep.get("title_variants"):
                p_copy["title_variants"] = ep["title_variants"]
            p_copy["folder_rel"] = ep_dir.name
            p_copy["image_urls"] = {
                fn: f"/episodes/{ep_dir.name}/media/{fn}"
                for fn in cfg.get("ordered_images") or []
            }
            p_copy["thumbnail_url"] = (
                f"/episodes/{ep_dir.name}/media/{cfg['thumbnail_file']}"
                if cfg.get("thumbnail_file")
                else None
            )
            p_copy["full_voice_url"] = (
                f"/episodes/{ep_dir.name}/media/{cfg['full_voice_file']}"
                if cfg.get("full_voice_file")
                else None
            )
            p_copy["music_name"] = music_path.name if music_path else None
            p_copy["music_volume"] = music_vol
            p_copy["channel_logo"] = logo_info
            p_copy["assemble_status"] = assembly_service.get_assemble_status(ep_id)
        else:
            p_copy["episode"] = {
                "id": ep_id,
                "title": p_copy.get("title") or ep_id,
                "status": "published",
                "stage": "Script Saved",
                "output_file": None,
                "video_purged": True,
            }
            p_copy["story_config"] = {
                **_default_story_config(),
                "caption_script": p_copy.get("narration_text") or "",
                "end_card_text": p_copy.get("end_card_text") or "",
            }
            p_copy["image_urls"] = {}
            p_copy["thumbnail_url"] = None
            p_copy["full_voice_url"] = None
            p_copy["channel_logo"] = logo_info
            p_copy["assemble_status"] = {"status": "idle", "pct": 0}
        enriched_parts.append(p_copy)
    out["parts"] = enriched_parts
    out["part_count"] = len(enriched_parts) or int(series.get("part_count") or 1)
    return out


def list_story_series() -> List[Dict[str, Any]]:
    raw = _get_series_list()
    return [enrich_story_series(s) for s in raw]


def update_story_series_meta(series_id: str, updates: Dict[str, Any]) -> Dict[str, Any]:
    items = _get_series_list()
    target = next((s for s in items if s.get("id") == series_id), None)
    if not target:
        raise ValueError(f"Series {series_id} not found.")
    if "category" in updates:
        new_cat = str(updates.get("category") or "").strip() or "Other"
        target["category"] = new_cat
        for p in target.get("parts") or []:
            ep_id = p.get("episode_id")
            if ep_id:
                episode_service.update_episode(ep_id, {"category": new_cat})
    _save_series_list(items)
    return enrich_story_series(target)


def delete_story_series(series_id: str) -> bool:
    items = _get_series_list()
    kept = [s for s in items if s.get("id") != series_id]
    if len(kept) == len(items):
        return False
    _save_series_list(kept)
    return True


def update_story_packaging(episode_id: str, updates: Dict[str, Any]) -> Dict[str, Any]:
    """Update active Title (re-scored), Description, Tags, and Pinned Comment on both Story Studio and episode."""
    ep = episode_service.get_episode_by_id(episode_id)
    if not ep:
        raise ValueError(f"Episode {episode_id} not found.")

    ep_updates: Dict[str, Any] = {}
    items = _get_series_list()
    target_part = None
    for ser in items:
        for p in ser.get("parts") or []:
            if p.get("episode_id") == episode_id:
                target_part = p
                break
        if target_part is not None:
            break

    if updates.get("title") is not None:
        clean_title = re.sub(r"\s+", " ", str(updates["title"] or "")).strip()[:80]
        if clean_title:
            thumb_txt = (target_part or {}).get("thumbnail_text") or ""
            lint_res = script_service.run_title_linter(clean_title, thumb_txt)
            ep_updates["title"] = clean_title
            if target_part is not None:
                target_part["title"] = clean_title
                target_part["title_score"] = int(lint_res.get("score") or 80)
                target_part["title_issues"] = lint_res.get("issues") or []

    if updates.get("description") is not None:
        desc_txt = str(updates["description"] or "").strip()
        ep_updates["description"] = desc_txt
        if target_part is not None:
            target_part["description"] = desc_txt

    if updates.get("pinned_comment") is not None:
        pin_txt = str(updates["pinned_comment"] or "").strip()
        ep_updates["pinned_comment"] = pin_txt
        if target_part is not None:
            target_part["pinned_comment"] = pin_txt

    if updates.get("tags") is not None:
        raw_tags = updates["tags"]
        if isinstance(raw_tags, str):
            tags_clean = [t.strip().lstrip("#") for t in raw_tags.split(",") if t.strip()]
        elif isinstance(raw_tags, (list, tuple)):
            tags_clean = [str(t).strip().lstrip("#") for t in raw_tags if str(t).strip()]
        else:
            tags_clean = []
        ep_updates["tags"] = tags_clean[:25]
        if target_part is not None:
            target_part["tags"] = tags_clean[:25]

    if target_part is not None:
        _save_series_list(items)
    if ep_updates:
        episode_service.update_episode(episode_id, ep_updates)

    return {
        "status": "success",
        "episode_id": episode_id,
        "title": ep_updates.get("title") or ep.get("title"),
        "title_score": (target_part or {}).get("title_score"),
        "description": ep_updates.get("description") if "description" in ep_updates else ep.get("description"),
        "tags": ep_updates.get("tags") if "tags" in ep_updates else ep.get("tags"),
        "pinned_comment": ep_updates.get("pinned_comment") if "pinned_comment" in ep_updates else ep.get("pinned_comment"),
    }


def _render_part_script_markdown(
    *,
    title: str,
    topic: str,
    part_number: int,
    part_count: int,
    smart_angle: str,
    tags: List[str],
    thumb_text: str,
    thumb_prompt: str,
    scenes: List[Dict[str, Any]],
) -> str:
    md_lines = [
        f"# {title}",
        f"Series: {topic} (Part {part_number} of {part_count})",
        f"Angle: {smart_angle}",
        f"Tags: {', '.join(tags)}",
        f"Thumbnail Concept ({thumb_text}): {thumb_prompt}",
        "",
    ]
    for s_idx, sc in enumerate(scenes, start=1):
        heading = "## Hook" if s_idx == 1 else f"## Scene {s_idx - 1} — {sc.get('title') or f'Beat {s_idx}'}"
        md_lines.extend([
            heading,
            f"[ON SCREEN: {sc.get('image_prompt') or ''}]",
            f'Voice: "{sc.get("voice_line") or ""}"',
            "Delivery: [Crisp, curious storytelling pace, tight pause on turn]",
            "",
        ])
    return "\n".join(md_lines).strip() + "\n"


def refine_story_part_with_gemini(
    episode_id: str,
    instruction: str,
    target_scope: str = "auto",
) -> Dict[str, Any]:
    """Use Gemini to update only what the user asked to improve in a Story Studio Part and sync all files."""
    clean_msg = (instruction or "").strip()
    if not clean_msg:
        raise ValueError("Tell Gemini what you want to change in this part.")

    email_service._load_env_vars()
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not script_service._is_real_key(gemini_key):
        raise ValueError("GEMINI_API_KEY is not configured in .env yet.")

    items = _get_series_list()
    target_series = None
    target_part = None
    for ser in items:
        for p in ser.get("parts") or []:
            if p.get("episode_id") == episode_id:
                target_series = ser
                target_part = p
                break
        if target_part is not None:
            break

    if not target_series or not target_part:
        raise ValueError(f"Story Studio part for {episode_id} not found.")

    scope = (target_scope or "auto").strip().lower()
    style_key = target_series.get("art_style") or "2d_cartoon"
    style_desc = ALLOWED_STORY_STYLES.get(style_key, ALLOWED_STORY_STYLES["2d_cartoon"])
    char_sheet = (target_series.get("character_sheet") or "").strip()
    topic = target_series.get("topic") or episode_id
    smart_angle = target_series.get("smart_angle") or ""
    p_num = int(target_part.get("part_number") or 1)
    p_count = int(target_series.get("part_count") or len(target_series.get("parts") or []) or 1)
    voice_rules = _read_channel_voice_rules()

    current_scenes = [
        {
            "scene_number": idx,
            "title": sc.get("title") or f"Beat {idx}",
            "voice_line": sc.get("voice_line") or "",
            "image_prompt": sc.get("image_prompt") or "",
        }
        for idx, sc in enumerate(target_part.get("scenes") or [], start=1)
    ]

    current_snapshot = {
        "title_variants": [
            v.get("title") if isinstance(v, dict) else str(v)
            for v in (target_part.get("title_variants") or [target_part.get("title") or ""])
        ],
        "thumbnail_text": target_part.get("thumbnail_text") or "",
        "thumbnail_prompt": target_part.get("thumbnail_prompt") or "",
        "cliffhanger": target_part.get("cliffhanger") or "",
        "end_card_text": target_part.get("end_card_text") or "",
        "description": target_part.get("description") or "",
        "tags": target_part.get("tags") or [],
        "pinned_comment": target_part.get("pinned_comment") or "",
        "scenes": current_scenes,
    }

    if scope.startswith("beat:"):
        scope_note = f"Focus strictly on scene_number {scope.split(':', 1)[1]} inside 'scenes' (return 'scenes' with ALL {len(current_scenes)} items, keeping the other beats identical and updating only the requested beat)."
    elif scope == "hook":
        scope_note = "Focus on making scene_number 1 ('Hook Beat') ultra-curious and targeting Hook Score 75+, plus aligning 'cliffhanger' if helpful. Keep all other scenes unchanged unless needed."
    elif scope == "narration":
        scope_note = "Focus on rewriting the spoken 'voice_line' fields inside 'scenes' (and 'cliffhanger') while keeping visual 'image_prompt' fields untouched unless asked."
    elif scope == "prompts":
        scope_note = "Focus on upgrading the visual 'image_prompt' fields inside 'scenes' (keeping the recurring character_sheet consistent!) and leave 'voice_line' fields untouched."
    elif scope == "titles_thumb":
        scope_note = "Focus ONLY on 'title_variants' (3 curiosity titles <= 55 chars), 'thumbnail_text' (<= 3 words), and 'thumbnail_prompt'."
    elif scope == "seo":
        scope_note = "Focus ONLY on 'description', 'tags' (15-20 SEO keywords), and 'pinned_comment'."
    elif scope == "all":
        scope_note = "Rewrite/improve this entire Part (titles, thumbnail, narration, image prompts, and YouTube SEO bundle) based on the user's feedback."
    else:
        scope_note = "Inspect the user's request and update ONLY the fields/scenes they asked to improve, leaving satisfied sections unchanged."

    voice_block = f"\nCHANNEL VOICE RULES:\n{voice_rules}\n" if voice_rules else ""
    creative_visual_block = (
        f"\n{_creative_visual_brief()}\n"
        if scope in ("auto", "all", "prompts", "titles_thumb", "hook") or scope.startswith("beat:")
        else ""
    )
    prompt = f"""You are editing an existing YouTube Shorts Story Studio Part based on the creator's feedback.{voice_block}
SERIES CONTEXT:
- Topic: {topic}
- Part: {p_num} of {p_count}
- Series Angle: {smart_angle}
- Art Style: {style_desc}
- Locked Character Anchor (MUST remain present in any updated image/thumbnail prompt): {char_sheet or 'Consistent story protagonist'}

EDIT SCOPE DIRECTIVE:
{scope_note}
{creative_visual_block}
CREATOR FEEDBACK / CHANGE REQUEST:
{clean_msg}

CURRENT PART DATA (JSON):
{json.dumps(current_snapshot, ensure_ascii=False, indent=2)}

Return ONLY valid raw JSON (no markdown fences) containing:
- "reply": Short 1-sentence summary of what you updated for the UI
- PLUS only the keys you changed from: "title_variants" (array of 3 strings <=55 chars), "thumbnail_text" (<=3 words), "thumbnail_prompt", "cliffhanger", "end_card_text", "description", "tags" (array of 15-20 strings), "pinned_comment", and/or "scenes" (full array of all scenes where each item has "scene_number", "title", "voice_line", "image_prompt")."""

    raw_text, model_used, err = script_service.call_gemini_text(gemini_key, prompt)
    parsed = _extract_json_block(raw_text) if raw_text else None
    if not parsed:
        raise ValueError(f"Gemini could not refine this part cleanly ({err or 'invalid response'}). Try rephrasing your request.")

    updated_fields: List[str] = []

    if isinstance(parsed.get("scenes"), list) and parsed["scenes"]:
        new_scenes = []
        old_by_num = {int(sc.get("scene_number") or i + 1): sc for i, sc in enumerate(target_part.get("scenes") or [])}
        for idx, sc in enumerate(parsed["scenes"], start=1):
            s_num = int(sc.get("scene_number") or idx)
            prev = old_by_num.get(s_num) or {}
            v_line = re.sub(r"\s+", " ", str(sc.get("voice_line") or prev.get("voice_line") or "")).strip()
            i_prompt = re.sub(r"\s+", " ", str(sc.get("image_prompt") or prev.get("image_prompt") or "")).strip()
            if char_sheet and i_prompt and char_sheet.lower()[:18] not in i_prompt.lower():
                i_prompt = f"{i_prompt}, featuring {char_sheet}"
            new_scenes.append({
                "scene_number": idx,
                "title": str(sc.get("title") or prev.get("title") or f"Beat {idx}").strip()[:48],
                "voice_line": v_line,
                "image_prompt": i_prompt,
                "expected_filename": f"{episode_id}_s{idx}_img.png",
            })
        target_part["scenes"] = new_scenes
        updated_fields.append("Scenes / Prompts")

    if parsed.get("thumbnail_text") is not None:
        t_words = " ".join(str(parsed["thumbnail_text"] or "").split()[:3]).upper()
        if t_words:
            target_part["thumbnail_text"] = t_words
            updated_fields.append("Thumbnail Text")

    if parsed.get("thumbnail_prompt") is not None:
        tp = re.sub(r"\s+", " ", str(parsed["thumbnail_prompt"] or "")).strip()
        if tp:
            if char_sheet and char_sheet.lower()[:18] not in tp.lower():
                tp = f"{tp}, featuring {char_sheet}"
            target_part["thumbnail_prompt"] = tp
            updated_fields.append("Thumbnail Prompt")

    if isinstance(parsed.get("title_variants"), list) and parsed["title_variants"]:
        thumb_txt = target_part.get("thumbnail_text") or ""
        cands = [re.sub(r"\s+", " ", str(t or "")).strip()[:68] for t in parsed["title_variants"] if str(t or "").strip()]
        if cands:
            scored = _score_title_variants(cands, thumb_txt, cands[0])
            target_part["title_variants"] = scored
            target_part["title"] = scored[0]["title"]
            target_part["title_score"] = scored[0]["score"]
            target_part["title_issues"] = scored[0].get("issues") or []
            updated_fields.append("A/B Titles")

    if parsed.get("cliffhanger") is not None:
        cliff = str(parsed["cliffhanger"] or "").strip()
        if cliff:
            target_part["cliffhanger"] = cliff
            updated_fields.append("Cliffhanger")

    if parsed.get("end_card_text") is not None:
        target_part["end_card_text"] = str(parsed["end_card_text"] or "").strip()[:48]
        updated_fields.append("End Card")

    if parsed.get("description") is not None:
        desc = str(parsed["description"] or "").strip()
        if desc:
            target_part["description"] = desc
            updated_fields.append("Description")

    if parsed.get("tags") is not None:
        clean_tags = _clean_tags_list(parsed["tags"], topic, p_num)
        if clean_tags:
            target_part["tags"] = clean_tags
            updated_fields.append("SEO Tags")

    if parsed.get("pinned_comment") is not None:
        pin = str(parsed["pinned_comment"] or "").strip()
        if pin:
            target_part["pinned_comment"] = pin
            updated_fields.append("Pinned Comment")

    scenes_final = target_part.get("scenes") or []
    narration_text = " ".join(str(sc.get("voice_line") or "").strip() for sc in scenes_final).strip()
    target_part["narration_text"] = narration_text

    hook_line = (scenes_final[0].get("voice_line") if scenes_final else "") or narration_text
    hook_res = script_service.run_hookscore(hook_line, episode_id=episode_id)
    if isinstance(hook_res, dict) and hook_res.get("score") is not None:
        target_part["hook_score"] = hook_res.get("score")
        target_part["hook_band"] = hook_res.get("band") or ""
        target_part["hook_weakest_tip"] = hook_res.get("weakest_tip") or ""

    _save_series_list(items)

    # Sync episode metadata, script.md, story_config.json & prompts.json while keeping uploaded media intact
    ep = episode_service.get_episode_by_id(episode_id)
    if ep:
        ep_updates = {
            "title": target_part.get("title") or ep.get("title"),
            "title_variants": target_part.get("title_variants") or ep.get("title_variants"),
            "tags": target_part.get("tags") or ep.get("tags"),
            "description": target_part.get("description") or ep.get("description"),
            "pinned_comment": target_part.get("pinned_comment") or ep.get("pinned_comment"),
            "score": int(target_part.get("hook_score") or ep.get("score") or 80),
        }
        ep_folder = _locate_ep_folder(episode_id, ep_updates["title"])
        md_text = _render_part_script_markdown(
            title=ep_updates["title"],
            topic=topic,
            part_number=p_num,
            part_count=p_count,
            smart_angle=smart_angle,
            tags=ep_updates["tags"] or [],
            thumb_text=target_part.get("thumbnail_text") or "VIRAL STORY",
            thumb_prompt=target_part.get("thumbnail_prompt") or "",
            scenes=scenes_final,
        )
        (ep_folder / "script.md").write_text(md_text, encoding="utf-8")

        cfg_updates: Dict[str, Any] = {"caption_script": narration_text}
        if "End Card" in updated_fields:
            cfg_updates["end_card_text"] = target_part.get("end_card_text") or ""
        save_episode_story_config(episode_id, cfg_updates)

        with DATA_LOCK:
            all_prompts = read_json(PROMPTS_FILE, [])
            if not isinstance(all_prompts, list):
                all_prompts = []
            existing_ep_prompts = {p.get("id"): p for p in all_prompts if p.get("episode_id") == episode_id}
            other_prompts = [p for p in all_prompts if p.get("episode_id") != episode_id]

            synced_ep_prompts: List[Dict[str, Any]] = []
            for s_idx, sc in enumerate(scenes_final, start=1):
                pid = f"q_{episode_id}_s{s_idx}_img"
                prev_p = dict(existing_ep_prompts.get(pid) or {})
                prev_p.update({
                    "id": pid,
                    "episode_id": episode_id,
                    "episode_title": ep_updates["title"],
                    "scene": sc.get("title") or f"Beat {s_idx}",
                    "scene_number": s_idx,
                    "badge_label": f"Cartoon Beat {s_idx}",
                    "target_tool": prev_p.get("target_tool") or "Gemini / ImageFX",
                    "model": prev_p.get("model") or "Image Generator (9:16)",
                    "type": "image",
                    "status": prev_p.get("status") or "pending",
                    "bar_color": prev_p.get("bar_color") or "bg-[#1FB6A6]",
                    "status_label": prev_p.get("status_label") or "Pending beat image",
                    "prompt_heading": f"Beat {s_idx} Cartoon Image Prompt",
                    "prompt_text": sc.get("image_prompt") or "",
                    "specs": ["Aspect: 9:16 Vertical", f"Style: {style_key}"],
                    "expected_filename": f"{episode_id}_s{s_idx}_img",
                    "expected_format": prev_p.get("expected_format") or ".png",
                    "voice_line": sc.get("voice_line") or "",
                })
                synced_ep_prompts.append(prev_p)

            tpid = f"q_{episode_id}_thumb"
            prev_tp = dict(existing_ep_prompts.get(tpid) or {})
            t_stem = f"{episode_id}_thumb"
            t_txt = target_part.get("thumbnail_text") or "VIRAL STORY"
            prev_tp.update({
                "id": tpid,
                "episode_id": episode_id,
                "episode_title": ep_updates["title"],
                "scene": "Cover Thumbnail",
                "scene_number": 0,
                "badge_label": f"Thumbnail ({t_txt})",
                "target_tool": prev_tp.get("target_tool") or "Gemini / ImageFX / Canva",
                "model": prev_tp.get("model") or "High-CTR Thumbnail Cover",
                "type": "image",
                "is_thumbnail": True,
                "status": prev_tp.get("status") or "pending",
                "bar_color": prev_tp.get("bar_color") or "bg-[#FF5E5B]",
                "status_label": prev_tp.get("status_label") or "Pending thumbnail cover",
                "prompt_heading": f"High-CTR Thumbnail Prompt — Save as {t_stem}.png",
                "prompt_text": target_part.get("thumbnail_prompt") or "",
                "specs": [f"Text Concept: {t_txt}", f"Save As: {t_stem}.png"],
                "expected_filename": t_stem,
                "expected_format": prev_tp.get("expected_format") or ".png",
            })
            synced_ep_prompts.append(prev_tp)

            write_json_atomic(ep_folder / "prompts.json", synced_ep_prompts)
            write_json_atomic(PROMPTS_FILE, other_prompts + synced_ep_prompts)

        ep_updates["total_prompts"] = len(synced_ep_prompts)
        ep_updates["fulfilled_prompts"] = sum(1 for p in synced_ep_prompts if p.get("status") == "fulfilled")
        episode_service.update_episode(episode_id, ep_updates)

    enriched_ser = enrich_story_series(target_series)
    enriched_part = next((p for p in enriched_ser.get("parts") or [] if p.get("episode_id") == episode_id), target_part)
    reply_txt = str(parsed.get("reply") or "").strip() or (
        f"Updated {', '.join(updated_fields)} via {model_used}." if updated_fields else f"Refined Part {p_num} via {model_used}."
    )
    return {
        "status": "updated",
        "episode_id": episode_id,
        "model_used": model_used,
        "reply": reply_txt,
        "updated_fields": updated_fields,
        "series": enriched_ser,
        "part": enriched_part,
    }


def _mark_thumbnail_prompt_fulfilled(episode_id: str, rel_path: str, filename: str) -> None:
    with DATA_LOCK:
        all_prompts = read_json(PROMPTS_FILE, [])
        updated = False
        for p in all_prompts:
            if p.get("episode_id") == episode_id and (p.get("is_thumbnail") or p.get("scene_number") == 0):
                p["status"] = "fulfilled"
                p["status_label"] = "Thumbnail Uploaded"
                p["file_path"] = rel_path
                p["fulfilled_file"] = filename
                updated = True
        if updated:
            write_json_atomic(PROMPTS_FILE, all_prompts)
            ep_dir = _locate_ep_folder(episode_id)
            ep_prompts = [p for p in all_prompts if p.get("episode_id") == episode_id]
            write_json_atomic(ep_dir / "prompts.json", ep_prompts)


def save_story_images(episode_id: str, files: List[Tuple[str, bytes]], replace: bool = False) -> Dict[str, Any]:
    if not files:
        raise ValueError("Select at least one image file.")
    ep = episode_service.get_episode_by_id(episode_id)
    if not ep:
        raise ValueError(f"Episode {episode_id} not found.")

    ep_dir = _locate_ep_folder(episode_id, ep.get("title", ""))
    media_dir = ep_dir / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    cfg = get_episode_story_config(episode_id)

    if replace:
        for old_name in list(cfg.get("ordered_images") or []):
            old_path = media_dir / old_name
            if old_path.exists():
                try:
                    old_path.unlink()
                except OSError:
                    pass
        cfg["ordered_images"] = []

    saved_names: List[str] = []
    sorted_files = sorted(files, key=lambda item: _natural_sort_key(item[0]))
    for raw_name, raw_bytes in sorted_files:
        ext = Path(raw_name).suffix.lower()
        if ext not in assembly_service.IMAGE_EXTS:
            continue
        clean = prompt_extractor.sanitize_filename(raw_name, fallback=f"{episode_id}_beat{len(saved_names) + 1}.png")
        dest = media_dir / clean
        if dest.exists() and not replace:
            clean = f"{dest.stem}_{int(time.time() % 10000)}{ext}"
            dest = media_dir / clean
        dest.write_bytes(raw_bytes)
        saved_names.append(clean)
        if clean not in cfg["ordered_images"]:
            cfg["ordered_images"].append(clean)

    if not saved_names:
        raise ValueError("No valid PNG, JPG, or WEBP image files were uploaded.")

    save_episode_story_config(episode_id, {"ordered_images": cfg["ordered_images"]})

    # Also sync matching beat prompts so Prompts & Files reflects upload counts
    ep_prompts = read_json(ep_dir / "prompts.json", [])
    beat_prompts = [p for p in ep_prompts if p.get("type") == "image" and not p.get("is_thumbnail") and p.get("scene_number", 0) > 0]
    beat_prompts.sort(key=lambda p: int(p.get("scene_number") or 0))
    for idx, fn in enumerate(cfg["ordered_images"]):
        if idx < len(beat_prompts):
            rel = str((media_dir / fn).relative_to(BASE_DIR)).replace("\\", "/")
            beat_prompts[idx]["status"] = "fulfilled"
            beat_prompts[idx]["status_label"] = "Story Studio"
            beat_prompts[idx]["file_path"] = rel
            beat_prompts[idx]["fulfilled_file"] = fn
    write_json_atomic(ep_dir / "prompts.json", ep_prompts)
    with DATA_LOCK:
        all_prompts = read_json(PROMPTS_FILE, [])
        if not isinstance(all_prompts, list):
            all_prompts = []
        all_prompts = [p for p in all_prompts if p.get("episode_id") != episode_id]
        all_prompts.extend(ep_prompts)
        prompt_extractor._sync_after_bulk_fulfill(all_prompts, {episode_id})
    return get_episode_story_config(episode_id)


def delete_story_image(episode_id: str, filename: str) -> Dict[str, Any]:
    ep_dir = _locate_ep_folder(episode_id)
    media_dir = ep_dir / "media"
    target = (media_dir / Path(filename).name).resolve()
    if target.parent == media_dir.resolve() and target.exists():
        target.unlink()
    cfg = get_episode_story_config(episode_id)
    ordered = [fn for fn in (cfg.get("ordered_images") or []) if fn != Path(filename).name]
    return save_episode_story_config(episode_id, {"ordered_images": ordered})


def save_story_voice(episode_id: str, filename: str, raw_bytes: bytes) -> Dict[str, Any]:
    ep = episode_service.get_episode_by_id(episode_id)
    if not ep:
        raise ValueError(f"Episode {episode_id} not found.")
    ext = Path(filename or "voice.mp3").suffix.lower()
    if ext not in assembly_service.AUDIO_EXTS:
        raise ValueError("Unsupported voice format. Upload MP3, WAV, M4A, AAC, or OGG.")
    ep_dir = _locate_ep_folder(episode_id, ep.get("title", ""))
    media_dir = ep_dir / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    for old in media_dir.glob("full_voice.*"):
        try:
            old.unlink()
        except OSError:
            pass
    save_name = f"full_voice{ext}"
    (media_dir / save_name).write_bytes(raw_bytes)
    return save_episode_story_config(episode_id, {"full_voice_file": save_name})


def save_story_thumbnail(episode_id: str, filename: str, raw_bytes: bytes) -> Dict[str, Any]:
    ep = episode_service.get_episode_by_id(episode_id)
    if not ep:
        raise ValueError(f"Episode {episode_id} not found.")
    ext = Path(filename or "thumb.png").suffix.lower()
    if ext not in assembly_service.IMAGE_EXTS:
        raise ValueError("Unsupported thumbnail image. Upload PNG, JPG, or WEBP.")
    ep_dir = _locate_ep_folder(episode_id, ep.get("title", ""))
    media_dir = ep_dir / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    for old in media_dir.glob(f"{episode_id}_thumb.*"):
        try:
            old.unlink()
        except OSError:
            pass
    save_name = f"{episode_id}_thumb{ext}"
    dest = media_dir / save_name
    dest.write_bytes(raw_bytes)
    rel = str(dest.relative_to(BASE_DIR)).replace("\\", "/")
    _mark_thumbnail_prompt_fulfilled(episode_id, rel, save_name)
    return save_episode_story_config(episode_id, {"thumbnail_file": save_name})


def _detect_speech_pauses(ffmpeg_exe: str, voice_path: Path, total_dur: float) -> List[float]:
    """Detect midpoints of natural speech pauses using FFmpeg silencedetect (~0 MB overhead)."""
    if total_dur <= 1.0:
        return []
    cmd = [
        ffmpeg_exe,
        "-i", str(voice_path),
        "-af", "silencedetect=noise=-32dB:d=0.18",
        "-f", "null", "-",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
        stderr = proc.stderr or ""
    except Exception:
        return []

    mids: List[float] = []
    cur_start: Optional[float] = None
    for ln in stderr.splitlines():
        m_s = re.search(r"silence_start:\s*([0-9.]+)", ln)
        if m_s:
            cur_start = float(m_s.group(1))
            continue
        m_e = re.search(r"silence_end:\s*([0-9.]+)", ln)
        if m_e:
            end_t = float(m_e.group(1))
            start_t = cur_start if cur_start is not None else end_t
            mid = (start_t + end_t) * 0.5
            if 0.8 < mid < total_dur - 0.8:
                mids.append(mid)
            cur_start = None
    return mids


def _compute_image_durations(
    ffmpeg_exe: str,
    image_count: int,
    voice_path: Optional[Path],
    voice_dur: float,
    timing_mode: str,
    slide_seconds: float,
    caption_script: str,
    xfade_dur: float,
    reserve_cover: float,
    reserve_end_card: float,
) -> Tuple[List[float], float]:
    """Return exact per-image durations (accounting for xfade overlap) and final audio duration."""
    if image_count <= 0:
        return [], 0.0

    overlap_extra = max(0, image_count - 1) * xfade_dur
    if voice_path is None or voice_dur <= 0.5:
        per = max(1.6, slide_seconds)
        durs = [per] * image_count
        net_visual = reserve_cover + sum(durs) - overlap_extra + reserve_end_card
        return durs, max(2.5, net_visual)

    target_net_story = max(image_count * 1.5, voice_dur)
    target_sum_raw = target_net_story + overlap_extra

    if timing_mode == "equal":
        per = max(1.4, target_sum_raw / image_count)
        return [per] * image_count, max(voice_dur, target_net_story + reserve_cover + reserve_end_card)

    # Auto-sync cuts near speech pauses when available
    if image_count == 1:
        return [target_sum_raw], max(voice_dur, target_net_story + reserve_cover + reserve_end_card)

    pauses = _detect_speech_pauses(ffmpeg_exe, voice_path, voice_dur)
    boundaries = [0.0]
    for idx in range(1, image_count):
        ideal = (idx / image_count) * voice_dur
        min_b = boundaries[-1] + 1.25
        max_b = voice_dur - (image_count - idx) * 1.25
        chosen = ideal
        if pauses:
            nearest = min(pauses, key=lambda p: abs(p - ideal))
            if abs(nearest - ideal) <= max(0.85, (voice_dur / image_count) * 0.45):
                chosen = nearest
        chosen = max(min_b, min(max_b, chosen))
        boundaries.append(chosen)
    boundaries.append(voice_dur)

    net_durs = [max(1.2, boundaries[i + 1] - boundaries[i]) for i in range(image_count)]
    # Add transition overlap cushion onto every slide before the last transition so total net time matches audio
    raw_durs = [
        net_durs[i] + (xfade_dur if i < image_count - 1 else 0.0)
        for i in range(image_count)
    ]
    total_net = sum(net_durs) + reserve_cover + reserve_end_card
    return raw_durs, max(voice_dur, total_net)


def _motion_filter_for_slide(motion_mode: str, idx: int, dur_sec: float, w: int, h: int, kb_w: int, kb_h: int) -> str:
    frames = max(30, int(math.ceil(dur_sec * 30)))
    mode = MOTION_ROTATION[idx % len(MOTION_ROTATION)] if motion_mode == "auto_mix" else (
        "zoom_in" if motion_mode == "zoom_in" else MOTION_ROTATION[(idx * 2 + 1) % len(MOTION_ROTATION)]
    )
    if mode == "zoom_out":
        zp = (
            f"zoompan=z='if(lte(on,1),1.15,max(1.00,zoom-0.0014))':d={frames}:"
            f"x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={w}x{h}:fps=30"
        )
    elif mode == "pan_lr":
        zp = (
            f"zoompan=z='1.12':d={frames}:"
            f"x='(iw-iw/zoom)*on/{max(1, frames - 1)}':y='ih/2-(ih/zoom/2)':s={w}x{h}:fps=30"
        )
    elif mode == "pan_rl":
        zp = (
            f"zoompan=z='1.12':d={frames}:"
            f"x='(iw-iw/zoom)*(1-on/{max(1, frames - 1)})':y='ih/2-(ih/zoom/2)':s={w}x{h}:fps=30"
        )
    else:
        zp = (
            f"zoompan=z='min(zoom+0.0014,1.15)':d={frames}:"
            f"x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={w}x{h}:fps=30"
        )
    return (
        f"scale={kb_w}:{kb_h}:force_original_aspect_ratio=increase,crop={kb_w}:{kb_h},"
        f"{zp},setsar=1,format=yuv420p"
    )


_EMPHASIS_WORDS = {
    "never", "secret", "failed", "crash", "crashed", "banned", "deleted",
    "hack", "hacked", "rich", "billion", "billions", "million", "millions",
    "crore", "crores", "shocked", "overnight", "mistake", "only", "zero",
    "free", "stopped", "broken", "crazy", "genius", "trapped", "twist",
}

CAPTION_Y_MAP = {
    "top": "h*0.14",
    "upper": "h*0.28",
    "center": "h*0.48",
    "safe": "h*0.60",
    "lower": "h*0.69",
    "bottom_safe": "h*0.74",
}

CAPTION_Y_PCT_PRESETS = {
    "top": 14.0,
    "upper": 28.0,
    "center": 48.0,
    "safe": 60.0,
    "lower": 69.0,
    "bottom_safe": 74.0,
}

STORY_LOGO_POS_XY = {
    "top-right": (88.0, 8.0),
    "top-left": (12.0, 8.0),
    "bottom-right": (88.0, 80.0),
    "bottom-left": (12.0, 80.0),
    "center": (50.0, 50.0),
}


def _is_emphasis_chunk(text: str) -> bool:
    if re.search(r"\d", text or ""):
        return True
    tokens = [re.sub(r"[^a-zA-Z]", "", w).lower() for w in (text or "").split()]
    return any(t in _EMPHASIS_WORDS for t in tokens)


def _trim_voice_silence(ffmpeg_exe: str, voice_path: Path, tmp_dir: Path) -> Tuple[Path, float]:
    """Strip leading/trailing dead air so the spoken hook hits on frame 1."""
    orig_dur = assembly_service._probe_duration_ffmpeg(ffmpeg_exe, voice_path, 0.0)
    trimmed = tmp_dir / "voice_trimmed.wav"
    cmd = [
        ffmpeg_exe, "-y", "-i", str(voice_path),
        "-af", (
            "silenceremove=start_periods=1:start_threshold=-38dB:start_silence=0.04,"
            "areverse,silenceremove=start_periods=1:start_threshold=-40dB:start_silence=0.10,areverse,"
            "aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo"
        ),
        str(trimmed),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
        if proc.returncode == 0 and trimmed.exists():
            new_dur = assembly_service._probe_duration_ffmpeg(ffmpeg_exe, trimmed, 0.0)
            if new_dur >= 0.7:
                return trimmed, new_dur
    except Exception:
        pass
    return voice_path, orig_dur


def _build_voice_and_sfx_mix(
    ffmpeg_exe: str,
    voice_path: Optional[Path],
    tmp_dir: Path,
    joined_dur: float,
    reserve_cover: float,
    sfx_offsets: List[float],
    sfx_enabled: bool,
) -> Optional[Path]:
    """Build a single synced WAV containing delayed narration + optional transition whoosh cues."""
    clean_offsets = [round(t, 3) for t in (sfx_offsets or []) if 0.15 < t < joined_dur - 0.25][:12]
    if not (sfx_enabled and clean_offsets):
        return None

    whoosh = tmp_dir / "whoosh.wav"
    cmd_w = [
        ffmpeg_exe, "-y", "-f", "lavfi",
        "-i", "anoisesrc=d=0.24:c=pink:r=44100:a=0.18",
        "-af", "bandpass=f=760:w=1150,afade=t=in:st=0:d=0.05,afade=t=out:st=0.08:d=0.16,volume=0.55,aformat=channel_layouts=stereo",
        str(whoosh),
    ]
    try:
        pw = subprocess.run(cmd_w, capture_output=True, text=True, timeout=25)
        if pw.returncode != 0 or not whoosh.exists():
            return None

        mixed_out = tmp_dir / "voice_sfx_mix.wav"
        delay_ms = int(round(reserve_cover * 1000))
        v_delay = f",adelay={delay_ms}|{delay_ms}" if (voice_path and delay_ms > 0) else ""
        fc: List[str] = [
            f"[0:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo{v_delay},apad=whole_dur={joined_dur:.3f}[vbase]"
        ]
        n = len(clean_offsets)
        if n == 1:
            fc.append("[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[ws0]")
        else:
            split_labels = "".join(f"[ws{i}]" for i in range(n))
            fc.append(f"[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,asplit={n}{split_labels}")

        mix_inputs = ["[vbase]"]
        for i, off_sec in enumerate(clean_offsets):
            ms = max(10, int(round(off_sec * 1000)))
            fc.append(f"[ws{i}]adelay={ms}|{ms},apad=whole_dur={joined_dur:.3f}[wd{i}]")
            mix_inputs.append(f"[wd{i}]")

        fc.append(f"{''.join(mix_inputs)}amix=inputs={n + 1}:duration=first:normalize=0,alimiter=limit=0.95[aout]")
        cmd_m = [ffmpeg_exe, "-y"]
        if voice_path:
            cmd_m += ["-i", str(voice_path)]
        else:
            cmd_m += ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"]
        cmd_m += [
            "-i", str(whoosh),
            "-filter_complex", ";".join(fc),
            "-map", "[aout]",
            "-t", f"{joined_dur:.3f}",
            str(mixed_out),
        ]
        pm = subprocess.run(cmd_m, capture_output=True, text=True, timeout=45)
        if pm.returncode == 0 and mixed_out.exists():
            return mixed_out
    except Exception:
        return None
    return None


def _build_caption_chunks(script_text: str, start_sec: float, end_sec: float) -> List[Tuple[float, float, str, bool]]:
    """Split spoken script into tight 2-3 word viral Shorts captions with keyword emphasis flags."""
    cleaned = re.sub(r"\[[^\]]+\]", " ", script_text or "")
    words = [w for w in re.sub(r"\s+", " ", cleaned).strip().split(" ") if w]
    if not words or end_sec <= start_sec + 0.4:
        return []

    chunks: List[str] = []
    i = 0
    while i < len(words):
        take = 3
        if i + 2 <= len(words) and len(" ".join(words[i:i + 3])) > 15:
            take = 2
        elif i + 3 <= len(words) and len(" ".join(words[i:i + 3])) <= 14:
            take = 3
        elif i + 2 <= len(words):
            take = 2
        # Respect sentence boundary naturally inside a chunk
        for k in range(1, min(take, len(words) - i) + 1):
            if words[i + k - 1].endswith((".", "!", "?", "—", ":")):
                take = k
                break
        seg_words = words[i:i + take]
        chunks.append(" ".join(seg_words))
        i += take

    weights = []
    for ch in chunks:
        w = max(3, len(re.sub(r"[^A-Za-z0-9]", "", ch)))
        if ch.endswith((".", "!", "?")):
            w += 4
        weights.append(w)
    total_w = max(1, sum(weights))
    span = end_sec - start_sec

    cues: List[Tuple[float, float, str, bool]] = []
    cursor = start_sec
    for idx, ch in enumerate(chunks):
        dur = span * (weights[idx] / total_w)
        nxt = end_sec if idx == len(chunks) - 1 else min(end_sec, cursor + dur)
        if nxt - cursor >= 0.16:
            cues.append((cursor, nxt, ch, _is_emphasis_chunk(ch)))
        cursor = nxt
    return cues


def _join_clips_with_xfade(
    ffmpeg_exe: str,
    clip_paths: List[Path],
    clip_durs: List[float],
    transition_style: str,
    xfade_dur: float,
    tmp_dir: Path,
    episode_id: str,
) -> Tuple[Path, float, List[float]]:
    """Join animated slide clips in small RAM-safe batches using xfade transitions and return cut offsets."""
    if len(clip_paths) == 1:
        return clip_paths[0], clip_durs[0], []

    seq_effects = XFADE_PRESETS.get(transition_style, XFADE_PRESETS["dynamic"])
    cur_path = clip_paths[0]
    cur_dur = assembly_service._probe_duration_ffmpeg(ffmpeg_exe, cur_path, clip_durs[0])
    offsets: List[float] = []

    for idx in range(1, len(clip_paths)):
        nxt_path = clip_paths[idx]
        nxt_dur = assembly_service._probe_duration_ffmpeg(ffmpeg_exe, nxt_path, clip_durs[idx])
        max_fade = max(0.08, min(cur_dur, nxt_dur) * 0.35)
        fade = min(xfade_dur, max_fade)
        offset = max(0.10, cur_dur - fade)
        if offset + fade > cur_dur:
            offset = max(0.06, cur_dur - fade)
        offsets.append(offset)
        effect = seq_effects[(idx - 1) % len(seq_effects)]
        out_step = tmp_dir / f"xf_step_{idx:02d}.mp4"

        pct = 45 + int((idx / max(1, len(clip_paths) - 1)) * 28)
        assembly_service._set_assembly_progress(
            episode_id,
            pct=pct,
            stage=f"Blending transition {idx}/{len(clip_paths) - 1} ({effect})...",
        )

        fc = (
            f"[0:v]settb=AVTB,fps=30,format=yuv420p[v0];"
            f"[1:v]settb=AVTB,fps=30,format=yuv420p[v1];"
            f"[v0][v1]xfade=transition={effect}:duration={fade:.3f}:offset={offset:.3f},format=yuv420p[vout]"
        )
        cmd = [
            ffmpeg_exe, "-y",
            "-i", str(cur_path),
            "-i", str(nxt_path),
            "-filter_complex", fc,
            "-map", "[vout]",
            "-an",
            "-c:v", "libx264",
            *assembly_service._ffmpeg_encode_flags("superfast"),
            "-crf", "19",
            "-pix_fmt", "yuv420p",
            str(out_step),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=assembly_service._ffmpeg_timeout_sec())
        if proc.returncode != 0:
            raise RuntimeError(f"Transition step {idx} failed: {(proc.stderr or proc.stdout)[-300:]}")
        cur_path = out_step
        cur_dur = assembly_service._probe_duration_ffmpeg(ffmpeg_exe, out_step, offset + nxt_dur)

    return cur_path, cur_dur, offsets


def build_story_video_for_episode(episode_id: str) -> Dict[str, Any]:
    """Assemble ordered story images + full voiceover + xfade transitions + viral captions into final MP4."""
    lock = assembly_service._get_episode_render_lock(episode_id)
    with lock:
        ep = episode_service.get_episode_by_id(episode_id)
        if not ep:
            raise ValueError(f"Episode {episode_id} not found.")

        ffmpeg_exe = assembly_service._find_ffmpeg_exe()
        if not ffmpeg_exe:
            raise RuntimeError("FFmpeg executable not found on this server.")

        cfg = get_episode_story_config(episode_id)
        ep_dir = _locate_ep_folder(episode_id, ep.get("title", ""))
        media_dir = ep_dir / "media"
        ordered = [media_dir / fn for fn in (cfg.get("ordered_images") or []) if (media_dir / fn).exists()]
        if not ordered:
            raise ValueError("Upload at least 1 cartoon/story image before building the video.")

        low_mem = assembly_service._is_low_mem_env()
        out_w, out_h = (864, 1536) if low_mem else (900, 1600)
        kb_w, kb_h = (864, 1536) if low_mem else (1080, 1920)

        raw_voice_file = cfg.get("full_voice_file")
        raw_voice_path = (media_dir / raw_voice_file) if raw_voice_file and (media_dir / raw_voice_file).exists() else None

        thumb_name = cfg.get("thumbnail_file")
        thumb_path = (media_dir / thumb_name) if (cfg.get("use_cover_frame") and thumb_name and (media_dir / thumb_name).exists()) else None
        reserve_cover = 0.25 if thumb_path else 0.0

        end_card_text = str(cfg.get("end_card_text") or "").strip()
        reserve_end = 1.25 if end_card_text else 0.0
        xfade_dur = float(cfg.get("transition_duration") or 0.35)

        assembly_service._set_assembly_progress(
            episode_id, status="running", pct=3, stage="Preparing voiceover & Cartoon scenes..."
        )

        with tempfile.TemporaryDirectory(prefix="story_build_") as td:
            tmp = Path(td)
            voice_path = raw_voice_path
            voice_dur = 0.0
            if raw_voice_path:
                if cfg.get("trim_silence", True):
                    voice_path, voice_dur = _trim_voice_silence(ffmpeg_exe, raw_voice_path, tmp)
                else:
                    voice_dur = assembly_service._probe_duration_ffmpeg(ffmpeg_exe, raw_voice_path, 0.0)

            slide_durs, total_dur = _compute_image_durations(
                ffmpeg_exe=ffmpeg_exe,
                image_count=len(ordered),
                voice_path=voice_path,
                voice_dur=voice_dur,
                timing_mode=str(cfg.get("timing_mode") or "auto_voice"),
                slide_seconds=float(cfg.get("slide_seconds") or 2.6),
                caption_script=str(cfg.get("caption_script") or ""),
                xfade_dur=xfade_dur,
                reserve_cover=reserve_cover,
                reserve_end_card=reserve_end,
            )

            # Extend final slide slightly if end card needs clean tail breathing room
            if reserve_end > 0 and slide_durs:
                slide_durs[-1] += reserve_end

            animated_clips: List[Path] = []
            animated_durs: List[float] = []

            if thumb_path:
                cover_clip = tmp / "cover_00.mp4"
                cmd_cover = [
                    ffmpeg_exe, "-y",
                    "-loop", "1", "-t", f"{reserve_cover:.3f}", "-i", str(thumb_path),
                    "-vf", f"scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},fps=30,setsar=1,format=yuv420p",
                    "-an",
                    "-c:v", "libx264", *assembly_service._ffmpeg_encode_flags("superfast"),
                    "-crf", "18", "-pix_fmt", "yuv420p",
                    str(cover_clip),
                ]
                subprocess.run(cmd_cover, check=True, capture_output=True, text=True, timeout=60)
                animated_clips.append(cover_clip)
                animated_durs.append(reserve_cover)

            total_imgs = len(ordered)
            for idx, img_path in enumerate(ordered):
                pct = 6 + int(((idx) / max(1, total_imgs)) * 38)
                assembly_service._set_assembly_progress(
                    episode_id, pct=pct, stage=f"Animating image {idx + 1}/{total_imgs}..."
                )
                dur = slide_durs[idx]
                seg_out = tmp / f"beat_{idx + 1:02d}.mp4"
                vf = _motion_filter_for_slide(str(cfg.get("motion_mode") or "auto_mix"), idx, dur, out_w, out_h, kb_w, kb_h)
                cmd_seg = [
                    ffmpeg_exe, "-y",
                    "-loop", "1", "-t", f"{dur:.3f}", "-i", str(img_path),
                    "-vf", vf,
                    "-t", f"{dur:.3f}",
                    "-an",
                    "-c:v", "libx264", *assembly_service._ffmpeg_encode_flags("superfast"),
                    "-crf", "19", "-pix_fmt", "yuv420p",
                    str(seg_out),
                ]
                proc = subprocess.run(cmd_seg, capture_output=True, text=True, timeout=assembly_service._ffmpeg_timeout_sec())
                if proc.returncode != 0:
                    raise RuntimeError(f"Animating image {idx + 1} failed: {(proc.stderr or proc.stdout)[-300:]}")
                animated_clips.append(seg_out)
                animated_durs.append(dur)

            joined_video, joined_dur, transition_offsets = _join_clips_with_xfade(
                ffmpeg_exe,
                animated_clips,
                animated_durs,
                transition_style=str(cfg.get("transition_style") or "dynamic"),
                xfade_dur=xfade_dur,
                tmp_dir=tmp,
                episode_id=episode_id,
            )

            # Build overlays (viral draggable captions + keyword pop + optional end card + custom logo)
            assembly_service._set_assembly_progress(episode_id, pct=75, stage="Rendering captions & mixing audio...")
            font_arg = assembly_service._find_drawtext_font()
            font_part = f":fontfile='{font_arg}'" if font_arg else ""
            cap_scale = max(0.60, min(1.50, float(cfg.get("caption_size_pct") or 100) / 100.0))
            font_size = max(24, int(round(out_w * 0.062 * cap_scale)))
            end_font_size = max(40, int(round(out_w * 0.068)))
            cap_pos_key = str(cfg.get("caption_position") or "safe")
            cap_x_ratio = max(0.10, min(0.90, float(cfg.get("caption_x_pct") or 50.0) / 100.0))
            cap_y_ratio = max(0.08, min(0.90, float(cfg.get("caption_y_pct") or CAPTION_Y_PCT_PRESETS.get(cap_pos_key, 60.0)) / 100.0))
            cap_x_expr = f"max(16,min(w-text_w-16,w*{cap_x_ratio:.4f}-text_w/2))"
            cap_y_expr = f"max(16,min(h-text_h-16,h*{cap_y_ratio:.4f}-text_h/2))"
            cap_style = str(cfg.get("caption_style") or "pop")
            cap_box_op = max(0.0, min(0.95, float(cfg.get("caption_box_opacity") or 0.0)))

            vf_filters: List[str] = ["format=yuv420p"]
            if cfg.get("captions_enabled") and str(cfg.get("caption_script") or "").strip():
                cap_end = max(0.5, min(joined_dur - (0.35 if reserve_end > 0 else 0.05), reserve_cover + (voice_dur if voice_dur > 0.5 else joined_dur - reserve_cover)))
                cues = _build_caption_chunks(str(cfg["caption_script"]), reserve_cover, cap_end)
                for c_idx, (cs, ce, c_txt, is_emph) in enumerate(cues):
                    cfile = tmp / f"cap_{c_idx:03d}.txt"
                    cfile.write_text(c_txt, encoding="utf-8")
                    cfile_esc = str(cfile).replace("\\", "/").replace(":", "\\:")
                    if cap_style == "coral":
                        txt_color = "white"
                        cur_fs = font_size
                        box_op = cap_box_op if cap_box_op > 0.02 else 0.90
                        box_part = f"box=1:boxcolor=#FF5D3B@{box_op:.2f}:boxborderw=14:"
                    elif cap_style == "pop":
                        txt_color = "#FFE066" if is_emph else "white"
                        cur_fs = int(round(font_size * 1.08)) if is_emph else font_size
                        box_part = f"box=1:boxcolor=black@{cap_box_op:.2f}:boxborderw=10:" if cap_box_op > 0.02 else ""
                    else:
                        txt_color = "white"
                        cur_fs = font_size
                        box_part = f"box=1:boxcolor=black@{cap_box_op:.2f}:boxborderw=10:" if cap_box_op > 0.02 else ""
                    vf_filters.append(
                        f"drawtext=textfile='{cfile_esc}':expansion=none{font_part}:"
                        f"fontsize={cur_fs}:fontcolor={txt_color}:borderw=5:bordercolor=black:"
                        f"shadowcolor=black@0.65:shadowx=2:shadowy=3:{box_part}"
                        f"x='{cap_x_expr}':y='{cap_y_expr}':enable='between(t,{cs:.2f},{ce:.2f})'"
                    )

            if end_card_text and joined_dur > 1.2:
                ec_start = max(0.2, joined_dur - reserve_end)
                ec_file = tmp / "end_card.txt"
                ec_file.write_text(end_card_text, encoding="utf-8")
                ec_esc = str(ec_file).replace("\\", "/").replace(":", "\\:")
                ec_y = "h*0.75" if cap_pos_key == "lower" else "h*0.68"
                vf_filters.append(
                    f"drawtext=textfile='{ec_esc}':expansion=none{font_part}:"
                    f"fontsize={end_font_size}:fontcolor=#FFE066:borderw=5:bordercolor=#1B2E28:"
                    f"box=1:boxcolor=#1B2E28@0.84:boxborderw=18:"
                    f"x=(w-text_w)/2:y={ec_y}:enable='between(t,{ec_start:.2f},{joined_dur:.2f})'"
                )

            sfx_offsets = transition_offsets[1:] if thumb_path else transition_offsets
            mixed_voice_path = _build_voice_and_sfx_mix(
                ffmpeg_exe=ffmpeg_exe,
                voice_path=voice_path,
                tmp_dir=tmp,
                joined_dur=joined_dur,
                reserve_cover=reserve_cover,
                sfx_offsets=sfx_offsets,
                sfx_enabled=bool(cfg.get("sfx_enabled", True)),
            )

            logo_path = assembly_service._find_channel_logo() if cfg.get("logo_enabled", True) else None
            music_path, music_vol = assembly_service._find_episode_music(episode_id)

            final_out = ep_dir / "final_render.mp4"
            raw_cache = ep_dir / "raw_no_music.mp4"
            tmp_raw_out = tmp / "story_raw_final.mp4"

            cmd_final = [ffmpeg_exe, "-y", "-i", str(joined_video)]
            audio_ready_mixed = mixed_voice_path is not None
            if audio_ready_mixed:
                cmd_final += ["-i", str(mixed_voice_path)]
            elif voice_path:
                cmd_final += ["-i", str(voice_path)]
            else:
                cmd_final += ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"]

            next_idx = 2
            logo_idx = None
            if logo_path and logo_path.exists():
                logo_idx = next_idx
                cmd_final += ["-i", str(logo_path)]
                next_idx += 1

            fc_parts: List[str] = []
            if vf_filters:
                fc_parts.append(f"[0:v]{','.join(vf_filters)}[vtxt]")
                v_label = "[vtxt]"
            else:
                v_label = "[0:v]"

            if logo_idx is not None:
                logo_size_pct = max(8.0, min(35.0, float(cfg.get("logo_size_pct") or 14.0)))
                logo_op = max(0.15, min(1.0, float(cfg.get("logo_opacity") or 0.88)))
                lw = max(36, (int(round(out_w * (logo_size_pct / 100.0))) // 2) * 2)
                lx_ratio = max(0.05, min(0.95, float(cfg.get("logo_x_pct") or 88.0) / 100.0))
                ly_ratio = max(0.05, min(0.95, float(cfg.get("logo_y_pct") or 8.0) / 100.0))
                fc_parts.append(
                    f"[{logo_idx}:v]scale={lw}:-1:flags=lanczos,format=rgba,colorchannelmixer=aa={logo_op:.2f}[lg];"
                    f"{v_label}[lg]overlay=x='max(12,min(W-w-12,W*{lx_ratio:.4f}-w/2))':y='max(12,min(H-h-12,H*{ly_ratio:.4f}-h/2))':eof_action=repeat,format=yuv420p[vout]"
                )
            else:
                fc_parts.append(f"{v_label}format=yuv420p[vout]")

            if audio_ready_mixed:
                fc_parts.append(
                    f"[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur={joined_dur:.3f}[aout]"
                )
            else:
                delay_ms = int(round(reserve_cover * 1000))
                voice_delay = f",adelay={delay_ms}|{delay_ms}" if (voice_path and delay_ms > 0) else ""
                fc_parts.append(
                    f"[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo{voice_delay},apad=whole_dur={joined_dur:.3f}[aout]"
                )

            cmd_final += [
                "-filter_complex", ";".join(fc_parts),
                "-map", "[vout]",
                "-map", "[aout]",
                "-t", f"{joined_dur:.3f}",
                "-c:v", "libx264", *assembly_service._ffmpeg_encode_flags("veryfast"),
                *assembly_service._ffmpeg_quality_flags("18"),
                "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
                "-movflags", "+faststart",
                str(tmp_raw_out),
            ]
            proc = assembly_service._run_ffmpeg_with_progress(
                cmd_final,
                expected_dur=joined_dur,
                start_pct=77,
                end_pct=91,
                episode_id=episode_id,
                stage_label="Encoding captioned Story video...",
                timeout_sec=assembly_service._ffmpeg_timeout_sec(),
            )
            if proc.returncode != 0:
                raise RuntimeError(f"Story final encode failed: {(proc.stderr or proc.stdout)[-400:]}")

            tmp_raw_copy = raw_cache.with_name(f".{raw_cache.stem}.tmp_{int(time.time() * 1000)}.mp4")
            shutil.copy2(str(tmp_raw_out), str(tmp_raw_copy))
            assembly_service._safe_replace_file(tmp_raw_copy, raw_cache)

            if music_path and music_path.exists():
                assembly_service._set_assembly_progress(episode_id, pct=92, stage="Mixing background music...")
                assembly_service._apply_edits_and_music_ffmpeg(
                    ffmpeg_exe,
                    raw_cache,
                    music_path,
                    music_vol,
                    assembly_service._read_episode_video_edits(episode_id),
                    final_out,
                    episode_id=episode_id,
                    progress_range=(92, 99),
                )
            else:
                tmp_final_copy = final_out.with_name(f".{final_out.stem}.tmp_{int(time.time() * 1000)}.mp4")
                shutil.copy2(str(raw_cache), str(tmp_final_copy))
                assembly_service._safe_replace_file(tmp_final_copy, final_out)

        rel_output = f"episodes/{ep_dir.name}/final_render.mp4"
        assembly_service._update_episode_render_state(episode_id, rel_output)
        res_payload = {
            "status": "success",
            "episode_id": episode_id,
            "output_file": rel_output,
            "duration_sec": round(joined_dur, 2),
            "images_used": len(ordered),
            "used_cover_frame": bool(thumb_path),
            "message": f"Built {round(joined_dur, 1)}s Story Short using {len(ordered)} images!",
        }
        assembly_service._set_assembly_progress(
            episode_id,
            status="ready",
            pct=100,
            stage="Story Video Ready!",
            result=res_payload,
        )
        return res_payload


def start_build_story_video_background(episode_id: str) -> Dict[str, Any]:
    """Kick off Story Studio FFmpeg build in a background thread using shared assembly progress status."""
    cur = assembly_service.get_assemble_status(episode_id)
    if cur.get("status") == "running":
        return cur
    ep = episode_service.get_episode_by_id(episode_id)
    if not ep:
        raise ValueError(f"Episode {episode_id} not found.")

    assembly_service._set_assembly_progress(
        episode_id,
        status="running",
        pct=1,
        stage="Starting Story Studio builder...",
        result=None,
    )

    def _runner():
        try:
            res = build_story_video_for_episode(episode_id)
            assembly_service._set_assembly_progress(
                episode_id,
                status="ready",
                pct=100,
                stage="Story Video Ready!",
                result=res,
            )
        except Exception as exc:
            logger.exception("Story build failed for %s", episode_id)
            assembly_service._set_assembly_progress(
                episode_id,
                status="error",
                stage="Build failed",
                result={"status": "error", "error": str(exc)},
            )

    threading.Thread(target=_runner, daemon=True).start()
    return assembly_service.get_assemble_status(episode_id)
