"""Shared thread-safe, atomic JSON persistence and filename sanitization utilities."""

import copy
import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any, Optional

DATA_LOCK = threading.RLock()

_INVALID_WIN_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def read_json(path: Path, default: Any) -> Any:
    """Read and parse a JSON file safely, returning a deep copy of default if missing or invalid."""
    if not path or not path.exists():
        return copy.deepcopy(default)
    try:
        raw = path.read_text(encoding="utf-8")
        if not raw.strip():
            return copy.deepcopy(default)
        return json.loads(raw)
    except Exception:
        return copy.deepcopy(default)


def write_json_atomic(path: Path, data: Any) -> None:
    """Write JSON atomically via a temporary file + os.replace with Windows lock retry."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tid = threading.get_ident()
    tmp_path = path.with_name(f".{path.stem}.tmp_{os.getpid()}_{tid}_{int(time.time() * 1000)}{path.suffix}")
    payload = json.dumps(data, indent=2, ensure_ascii=False)
    tmp_path.write_text(payload, encoding="utf-8")
    last_err: Optional[Exception] = None
    for attempt in range(6):
        try:
            os.replace(str(tmp_path), str(path))
            return
        except OSError as exc:
            last_err = exc
            time.sleep(0.05 * (attempt + 1))
    try:
        tmp_path.unlink(missing_ok=True)
    except OSError:
        pass
    if last_err is not None:
        raise last_err


def sanitize_filename(raw_name: str, fallback: str = "file.bin") -> str:
    """Strip directory paths and filesystem-unsafe characters while preserving readable names."""
    base = Path(str(raw_name or "").replace("\\", "/")).name.strip()
    cleaned = _INVALID_WIN_CHARS.sub("_", base).strip(". ")
    return cleaned or fallback
