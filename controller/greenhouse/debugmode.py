"""Debug mode: the control loop and the sensor service stay stopped, even after a restart.

Turned on and off on the Pi only (added 17 Dec 2026):

  sudo ghctl debug on [note]   stop greenhouse-control and greenhouse-sensors and keep them stopped
  sudo ghctl debug off         start them again (automatic control resumes)
  sudo ghctl debug             show whether it is on

`ghctl debug` is handled by a root-owned script (deploy/debug/greenhouse-debug, installed as
/usr/local/sbin/greenhouse-debug) because it writes under /etc/greenhouse and runs systemctl.
The file it writes, /etc/greenhouse/debug-mode, is what systemd checks: both service units carry
``ConditionPathExists=!/etc/greenhouse/debug-mode``, so neither starts at boot, after a crash or
from pi-setup.sh while the file is there. With them stopped, `ghctl hw …` owns the GPIO and I²C
pins for bench checks.

The script then runs `greenhouse debug-record on|off`, which copies the state into the database
(key ``controller:debug_mode``). The API on the Pi reads the file itself; the cloud server gets
the database copy through greenhouse-sync. The app and the display show a banner while it is on.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from .timeutil import iso, parse_iso, utcnow

DEFAULT_FLAG = "/etc/greenhouse/debug-mode"   # GH_DEBUG_FLAG overrides it (tests, a dev machine)
KV_KEY = "controller:debug_mode"
NOTE_MAX = 120

# One wording everywhere (app: src/contract/codes.ts DEBUG_MODE_TEXT; kiosk; push).
BANNER = ("Debug mode is on: automatic control and the sensor readings are stopped for testing. "
          "Watering, ventilation and dosing do not run. To end it, on the Pi: sudo ghctl debug off")


def _clean(d: dict[str, Any]) -> dict[str, Any]:
    note = str(d.get("note") or "").strip()[:NOTE_MAX]
    try:
        since = parse_iso(str(d["since"])) if d.get("since") else None
    except ValueError:
        since = None
    return {"on": True, "since": iso(since),
            "by": str(d.get("by") or "")[:64] or None, "note": note or None}


def read_flag(path: Path | None = None) -> dict[str, Any] | None:
    """The flag file's contents, or None when debug mode is off. A file that is not JSON still counts as on."""
    p = path or Path(os.environ.get("GH_DEBUG_FLAG", DEFAULT_FLAG))
    try:
        text = p.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except OSError:
        return {"on": True, "since": None, "by": None, "note": None}
    try:
        d = json.loads(text) if text.strip() else {}
    except ValueError:
        d = {}
    return _clean(d if isinstance(d, dict) else {})


def read_kv(db) -> dict[str, Any] | None:
    raw = db.kv_get(KV_KEY) or ""
    try:
        d = json.loads(raw) if raw.strip() else {}
    except ValueError:
        return None
    return _clean(d) if isinstance(d, dict) and d.get("on") else None


def status(db, role: str, path: Path | None = None) -> dict[str, Any] | None:
    """Debug mode as the app sees it: the Pi reads the flag file, the cloud reads the synced copy."""
    if role == "cloud":
        return read_kv(db)
    return read_flag(path)


def record(db, on: bool, by: str = "", note: str = "", since: str | None = None) -> dict[str, Any] | None:
    """Copy the state into the database (for the cloud) and the audit log. Called by greenhouse-debug."""
    from .models import AuditLog
    state = _clean({"by": by, "note": note, "since": since or iso(utcnow())}) if on else None
    # Off is written as "{}", not deleted: the cloud copy is replaced by the next sync, never left behind.
    db.kv_set(KV_KEY, json.dumps(state) if state else "{}")
    detail = {"debug_mode": "on" if on else "off", "note": state["note"] if state else None}
    with db.session() as s:
        s.add(AuditLog(actor=f"ghctl ({by})" if by else "ghctl", action="DEBUG_MODE_ON" if on else "DEBUG_MODE_OFF",
                       target="controller", detail=detail))
    return state
