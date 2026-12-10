import json
import logging
import math
import os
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
    "2d_cartoon": "Bold 2D expressive cartoon illustration, clean ink outlines, vibrant cinematic lighting, Zack D. Films storytelling energy, vertical 9:16",
    "comic_pop": "Modern graphic comic-book illustration, dramatic shadows, expressive character faces, high-contrast color pops, vertical 9:16",
    "minimal_vector": "Clean sleek flat-vector storytelling illustration, crisp geometric shapes, glowing tech UI icons, dark moody backdrop, vertical 9:16",
    "anime_drama": "Vibrant stylized anime storytelling frame, dramatic rim lighting, intense expressive closeup, vertical 9:16",
}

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
        "caption_script": "",
        "end_card_text": "",
        "aspect_ratio": "9:16",
    }


def get_episode_story_config(episode_id: str) -> Dict[str, Any]:
    cfg_path = _story_config_path(episode_id)
    raw = read_json(cfg_path, {})
    cfg = _default_story_config()
    if isinstance(raw, dict):
        cfg.update(raw)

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
        "caption_script",
        "end_card_text",
        "aspect_ratio",
    ):
        if k in updates and updates[k] is not None:
            cfg[k] = updates[k]

    if cfg["transition_style"] not in XFADE_PRESETS:
        cfg["transition_style"] = "dynamic"
    try:
        cfg["transition_duration"] = max(0.15, min(0.7, float(cfg.get("transition_duration") or 0.35)))
    except (TypeError, ValueError):
        cfg["transition_duration"] = 0.35
    try:
        cfg["slide_seconds"] = max(1.4, min(8.0, float(cfg.get("slide_seconds") or 2.6)))
    except (TypeError, ValueError):
        cfg["slide_seconds"] = 2.6
    cfg["use_cover_frame"] = bool(cfg.get("use_cover_frame", True))
    cfg["captions_enabled"] = bool(cfg.get("captions_enabled", True))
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

    parts: List[Dict[str, Any]] = []
    for p_num in range(1, part_count + 1):
        is_last = p_num == part_count
        if p_num == 1:
            part_sub = "The Hidden Beginning"
            thumb_text = "ALMOST FAILED?!"
            cliff = "Then one crazy mistake changed everything — watch Part 2." if not is_last else "That one small change turned into history."
            end_card = "WATCH PART 2 →" if not is_last else ""
        elif p_num == 2:
            part_sub = "The Viral Explosion"
            thumb_text = "SERVERS CRASHED!"
            cliff = "What happened in the final 48 hours shocked everyone in Part 3." if not is_last else "That single decision built an empire."
            end_card = "WATCH PART 3 →" if not is_last else ""
        else:
            part_sub = "The Billion-Dollar Payoff"
            thumb_text = "1,000 CRORE DEAL!"
            cliff = "Tiny teams with ruthless focus beat tech giants every single time."
            end_card = ""

        scenes = [
            {
                "title": "The 2-Second Hook",
                "voice_line": f"Nobody expected {clean_topic} to survive its very first week.",
                "image_prompt": f"{style_desc}, dramatic shocked character staring at a glowing cracked smartphone screen, massive question aura, crisp foreground focus",
            },
            {
                "title": "Before It Blew Up",
                "voice_line": "It started as a messy prototype nobody wanted to use.",
                "image_prompt": f"{style_desc}, tired young founder sitting late night in tiny cluttered room surrounded by coffee cups and sketchbooks",
            },
            {
                "title": "The Breaking Point",
                "voice_line": "The original idea completely failed, forcing a radical midnight decision.",
                "image_prompt": f"{style_desc}, giant red error warnings floating around a confused developer holding a stopwatch",
            },
            {
                "title": "Cutting Everything Away",
                "voice_line": "So they deleted almost every single feature and kept just one obsession.",
                "image_prompt": f"{style_desc}, glowing scissors cutting floating app icons away leaving one bright golden button in center",
            },
            {
                "title": "Overnight Shockwave",
                "voice_line": "Within hours, thousands flooded in faster than the tiny server could handle.",
                "image_prompt": f"{style_desc}, smoking overheating server rack with skyrocketing red graph lines bursting out of screen",
            },
            {
                "title": "Cliffhanger Reveal" if not is_last else "Final Legacy",
                "voice_line": cliff,
                "image_prompt": f"{style_desc}, silhouette looking toward a giant glowing golden door opening with dramatic light beams" if not is_last else f"{style_desc}, triumphant cartoon founder holding glowing rocket trophy against neon skyline",
            },
        ]
        parts.append({
            "part_number": p_num,
            "title": f"How {clean_topic} Was Really Built (Part {p_num})" if part_count > 1 else f"How {clean_topic} Was Really Built",
            "subtitle": part_sub,
            "thumbnail_text": thumb_text,
            "thumbnail_prompt": f"{style_desc}, eye-catching YouTube cover art for {clean_topic} story, shocked cartoon founder + bold metallic icon + dramatic huge '{thumb_text}' energy, dark neon contrast backdrop, crisp silhouette separation",
            "cliffhanger": cliff,
            "end_card_text": end_card,
            "scenes": scenes,
        })

    return {
        "smart_angle": angle,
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

    prompt = f"""You are a viral YouTube Shorts storytelling producer specializing in "How Famous Apps & Websites Were Actually Built & Why", told like Zack D. Films (zero fluff, huge curiosity hook in 2 seconds, fast visual beat every 2.5-3.5 seconds, intense retention).

Topic / App / Website: {topic.strip()}
Visual Art Style for ALL images & thumbnail: {style_desc}
Target Length per Short: {target_duration}

CRITICAL DECISIONS:
1. {angle_rule}
2. {parts_rule}
3. Make Part 1 end on an intense unresolved cliffhanger pointing to Part 2 (and Part 2 into Part 3 if 3 parts), so viewers rush to watch the next Short!
4. Keep titles <= 55 chars, clear & intriguing, and NEVER repeat the same words used in thumbnail_text.
5. Each Part MUST have 9 to 12 tight visual scenes (~8-12 spoken words per scene, so every 2.5-3.5 seconds changes image!).
6. Every image_prompt and thumbnail_prompt MUST use the exact consistent art style: "{style_desc}". Include a huge shocking visual + massive number/contrast idea inside thumbnail_prompt!

Return ONLY valid raw JSON (no markdown fences, no commentary) matching this exact schema:
{{
  "smart_angle": "Concise 1-sentence shock hook angle",
  "part_count": 2,
  "part_reason": "1 concise sentence explaining why this part count maximizes retention",
  "parts": [
    {{
      "part_number": 1,
      "title": "Curiosity title <= 55 chars (no duplication of thumbnail_text)",
      "thumbnail_text": "MAX 3 WORDS",
      "thumbnail_prompt": "Detailed 9:16 image prompt with expressive characters, app concept, dramatic lighting, and bold shock number visual",
      "cliffhanger": "Final hook line pointing to next part (or closing thought on final part)",
      "end_card_text": "WATCH PART 2 → (empty string on final part)",
      "scenes": [
        {{
          "title": "Hook Beat",
          "voice_line": "Short punchy spoken line (7-14 words, natural storytelling voice)",
          "image_prompt": "Detailed vertical 9:16 illustration prompt in the exact consistent art style"
        }}
      ]
    }}
  ]
}}"""

    raw_text, model_used, err = script_service.call_gemini_text(gemini_key, prompt)
    if raw_text:
        parsed = _extract_json_block(raw_text)
        if parsed and isinstance(parsed.get("parts"), list) and parsed["parts"]:
            cleaned_parts = []
            raw_parts = parsed["parts"][:3]
            if forced_parts in (1, 2, 3):
                raw_parts = raw_parts[:forced_parts]
            for idx, p in enumerate(raw_parts, start=1):
                scenes_clean = []
                for s_idx, sc in enumerate(p.get("scenes") or [], start=1):
                    v_line = re.sub(r"\s+", " ", str(sc.get("voice_line") or "")).strip()
                    i_prompt = re.sub(r"\s+", " ", str(sc.get("image_prompt") or "")).strip()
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
                cleaned_parts.append({
                    "part_number": idx,
                    "title": str(p.get("title") or f"How {topic} Was Built (Part {idx})").strip()[:68],
                    "subtitle": f"Part {idx} of {len(raw_parts)}",
                    "thumbnail_text": thumb_words,
                    "thumbnail_prompt": re.sub(r"\s+", " ", str(p.get("thumbnail_prompt") or f"{style_desc}, shocking viral cover art for {topic} showing {thumb_words}")).strip(),
                    "cliffhanger": str(p.get("cliffhanger") or "").strip(),
                    "end_card_text": "" if is_last else str(p.get("end_card_text") or f"WATCH PART {idx + 1} →").strip()[:28],
                    "scenes": scenes_clean,
                })
            if cleaned_parts:
                return {
                    "smart_angle": str(parsed.get("smart_angle") or f"Untold viral story behind {topic}").strip(),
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

    series_id = f"ser_{int(time.time())}"
    created_parts: List[Dict[str, Any]] = []

    for part in plan["parts"]:
        p_num = int(part["part_number"])
        title = part["title"]
        scenes = part["scenes"]
        thumb_prompt = part["thumbnail_prompt"]
        thumb_text = part["thumbnail_text"]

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
            f"Thumbnail Concept ({thumb_text}): {thumb_prompt}",
            "",
        ]
        for s_idx, sc in enumerate(scenes, start=1):
            heading = f"## Hook" if s_idx == 1 else f"## Scene {s_idx - 1} — {sc['title']}"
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
        lint_res = script_service.run_title_linter(title, thumb_text)

        episode_service.update_episode(ep_id, {
            "total_prompts": len(ep_prompts),
            "fulfilled_prompts": 0,
            "progress": 0,
            "score": int(hook_score_res.get("score") or 85),
            "tags": ["Shorts", clean_topic.replace(" ", ""), "TechStory", "StartupStory", f"Part{p_num}"],
            "description": f"{plan['smart_angle']}\n\n{part['cliffhanger']}".strip(),
            "story_series_id": series_id,
            "story_part_number": p_num,
        })

        save_episode_story_config(ep_id, {
            "caption_script": narration_text,
            "end_card_text": part.get("end_card_text") or "",
            "use_cover_frame": True,
        })

        created_parts.append({
            "part_number": p_num,
            "episode_id": ep_id,
            "title": title,
            "thumbnail_text": thumb_text,
            "thumbnail_prompt": thumb_prompt,
            "thumbnail_filename": f"{thumb_stem}.png",
            "cliffhanger": part["cliffhanger"],
            "end_card_text": part.get("end_card_text") or "",
            "narration_text": narration_text,
            "hook_score": hook_score_res.get("score"),
            "title_score": lint_res.get("score"),
            "title_issues": lint_res.get("issues") or [],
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
        "art_style": style_key,
        "smart_angle": plan["smart_angle"],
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
    """Attach live episode media, story_config, BGM & render state to each Part."""
    out = dict(series)
    enriched_parts = []
    for part in series.get("parts") or []:
        ep_id = part.get("episode_id")
        p_copy = dict(part)
        ep = episode_service.get_episode_by_id(ep_id) if ep_id else None
        if ep:
            ep_dir = _locate_ep_folder(ep_id, ep.get("title", ""))
            cfg = get_episode_story_config(ep_id)
            music_path, music_vol = assembly_service._find_episode_music(ep_id)
            p_copy["episode"] = ep
            p_copy["story_config"] = cfg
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
            p_copy["assemble_status"] = assembly_service.get_assemble_status(ep_id)
        enriched_parts.append(p_copy)
    out["parts"] = enriched_parts
    return out


def list_story_series() -> List[Dict[str, Any]]:
    raw = _get_series_list()
    live = []
    changed = False
    for s in raw:
        existing_parts = [p for p in (s.get("parts") or []) if episode_service.get_episode_by_id(p.get("episode_id", ""))]
        if not existing_parts:
            changed = True
            continue
        if len(existing_parts) != len(s.get("parts") or []):
            s = dict(s)
            s["parts"] = existing_parts
            changed = True
        live.append(enrich_story_series(s))
    if changed:
        _save_series_list(
            [
                {k: v for k, v in s.items()}
                for s in raw
                if any(episode_service.get_episode_by_id(p.get("episode_id", "")) for p in (s.get("parts") or []))
            ]
        )
    return live


def delete_story_series(series_id: str) -> bool:
    items = _get_series_list()
    kept = [s for s in items if s.get("id") != series_id]
    if len(kept) == len(items):
        return False
    _save_series_list(kept)
    return True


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


def _build_caption_chunks(script_text: str, start_sec: float, end_sec: float) -> List[Tuple[float, float, str]]:
    """Split spoken script into 2-4 word viral Shorts captions proportional to word length."""
    cleaned = re.sub(r"\[[^\]]+\]", " ", script_text or "")
    words = [w for w in re.sub(r"\s+", " ", cleaned).strip().split(" ") if w]
    if not words or end_sec <= start_sec + 0.4:
        return []

    chunks: List[str] = []
    i = 0
    while i < len(words):
        take = 3
        if i + 2 <= len(words) and len(" ".join(words[i:i + 3])) > 18:
            take = 2
        elif i + 4 <= len(words) and len(" ".join(words[i:i + 4])) <= 16:
            take = 4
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

    cues: List[Tuple[float, float, str]] = []
    cursor = start_sec
    for idx, ch in enumerate(chunks):
        dur = span * (weights[idx] / total_w)
        nxt = end_sec if idx == len(chunks) - 1 else min(end_sec, cursor + dur)
        if nxt - cursor >= 0.18:
            cues.append((cursor, nxt, ch))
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
) -> Tuple[Path, float]:
    """Join animated slide clips in small RAM-safe batches using xfade transitions."""
    if len(clip_paths) == 1:
        return clip_paths[0], clip_durs[0]

    seq_effects = XFADE_PRESETS.get(transition_style, XFADE_PRESETS["dynamic"])
    cur_path = clip_paths[0]
    cur_dur = clip_durs[0]

    for idx in range(1, len(clip_paths)):
        nxt_path = clip_paths[idx]
        nxt_dur = clip_durs[idx]
        fade = min(xfade_dur, max(0.12, min(cur_dur, nxt_dur) * 0.35))
        offset = max(0.15, cur_dur - fade)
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
        cur_dur = offset + nxt_dur

    return cur_path, cur_dur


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
        out_w, out_h = (720, 1280) if low_mem else (1080, 1920)
        kb_w, kb_h = (720, 1280) if low_mem else (1350, 2400)

        voice_file = cfg.get("full_voice_file")
        voice_path = (media_dir / voice_file) if voice_file and (media_dir / voice_file).exists() else None
        voice_dur = assembly_service._probe_duration_ffmpeg(ffmpeg_exe, voice_path, 0.0) if voice_path else 0.0

        thumb_name = cfg.get("thumbnail_file")
        thumb_path = (media_dir / thumb_name) if (cfg.get("use_cover_frame") and thumb_name and (media_dir / thumb_name).exists()) else None
        reserve_cover = 0.25 if thumb_path else 0.0

        end_card_text = str(cfg.get("end_card_text") or "").strip()
        reserve_end = 1.25 if end_card_text else 0.0

        xfade_dur = float(cfg.get("transition_duration") or 0.35)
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

        assembly_service._set_assembly_progress(
            episode_id, status="running", pct=3, stage="Preparing Cartoon / Story scenes..."
        )

        with tempfile.TemporaryDirectory(prefix="story_build_") as td:
            tmp = Path(td)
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

            joined_video, joined_dur = _join_clips_with_xfade(
                ffmpeg_exe,
                animated_clips,
                animated_durs,
                transition_style=str(cfg.get("transition_style") or "dynamic"),
                xfade_dur=xfade_dur,
                tmp_dir=tmp,
                episode_id=episode_id,
            )

            # Build overlays (viral 2-4 word captions + optional end card + optional channel logo) + audio mix
            assembly_service._set_assembly_progress(episode_id, pct=76, stage="Rendering viral captions & mixing voice...")
            font_arg = assembly_service._find_drawtext_font()
            font_part = f":fontfile='{font_arg}'" if font_arg else ""
            font_size = max(36, int(round(out_w * 0.062)))
            end_font_size = max(40, int(round(out_w * 0.068)))

            vf_filters: List[str] = ["format=yuv420p"]
            if cfg.get("captions_enabled") and str(cfg.get("caption_script") or "").strip():
                cap_end = max(0.5, min(joined_dur - (0.35 if reserve_end > 0 else 0.05), reserve_cover + (voice_dur if voice_dur > 0.5 else joined_dur - reserve_cover)))
                cues = _build_caption_chunks(str(cfg["caption_script"]), reserve_cover, cap_end)
                for c_idx, (cs, ce, c_txt) in enumerate(cues):
                    cfile = tmp / f"cap_{c_idx:03d}.txt"
                    cfile.write_text(c_txt, encoding="utf-8")
                    cfile_esc = str(cfile).replace("\\", "/").replace(":", "\\:")
                    vf_filters.append(
                        f"drawtext=textfile='{cfile_esc}':expansion=none{font_part}:"
                        f"fontsize={font_size}:fontcolor=white:borderw=5:bordercolor=black:"
                        f"shadowcolor=black@0.65:shadowx=2:shadowy=3:"
                        f"x=(w-text_w)/2:y=h*0.72:enable='between(t,{cs:.2f},{ce:.2f})'"
                    )

            if end_card_text and joined_dur > 1.2:
                ec_start = max(0.2, joined_dur - reserve_end)
                ec_file = tmp / "end_card.txt"
                ec_file.write_text(end_card_text, encoding="utf-8")
                ec_esc = str(ec_file).replace("\\", "/").replace(":", "\\:")
                vf_filters.append(
                    f"drawtext=textfile='{ec_esc}':expansion=none{font_part}:"
                    f"fontsize={end_font_size}:fontcolor=#FFE066:borderw=5:bordercolor=#1B2E28:"
                    f"box=1:boxcolor=#1B2E28@0.82:boxborderw=18:"
                    f"x=(w-text_w)/2:y=h*0.79:enable='between(t,{ec_start:.2f},{joined_dur:.2f})'"
                )

            logo_path = assembly_service._find_channel_logo()
            music_path, music_vol = assembly_service._find_episode_music(episode_id)

            final_out = ep_dir / "final_render.mp4"
            raw_cache = ep_dir / "raw_no_music.mp4"
            tmp_raw_out = tmp / "story_raw_final.mp4"

            cmd_final = [ffmpeg_exe, "-y", "-i", str(joined_video)]
            if voice_path:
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
                lw = max(72, int(out_w * 0.14))
                fc_parts.append(
                    f"[{logo_idx}:v]scale={lw}:-1,format=rgba,colorchannelmixer=aa=0.88[lg];"
                    f"{v_label}[lg]overlay=W-w-22:28:shortest=1,format=yuv420p[vout]"
                )
            else:
                fc_parts.append(f"{v_label}format=yuv420p[vout]")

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
