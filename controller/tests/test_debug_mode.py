"""Debug mode (17 Dec 2026): sudo ghctl debug on keeps greenhouse-control and greenhouse-sensors stopped.

The API reads the flag file on the Pi and the synced copy on the cloud, tells the app and the display,
and refuses commands at once with a plain reason instead of waiting for a control service that is off.
"""
from __future__ import annotations

import json
import subprocess
import uuid
from datetime import timedelta
from pathlib import Path

import pytest

from greenhouse import debugmode
from greenhouse import cloud as cloudmod
from greenhouse.models import AuditLog, Command
from greenhouse.timeutil import iso, utcnow

from .test_api import Rig
from .test_push import cloud, subscribe  # noqa: F401  (cloud is a fixture: a cloud server with a fake push sender)

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture
def flag(tmp_path, monkeypatch):
    p = tmp_path / "debug-mode"
    monkeypatch.setenv("GH_DEBUG_FLAG", str(p))
    return p


@pytest.fixture
def rig(tmp_path, flag):
    r = Rig(tmp_path)
    r.cycle()
    return r


def turn_on(flag, note="checking relay IN6"):
    flag.write_text(json.dumps({"since": "2026-12-17T04:20:00Z", "by": "jp", "note": note}))


def test_off_by_default(rig):
    h = rig.login()
    assert rig.client.get("/health").json()["debug_mode"] is None
    assert rig.client.get("/greenhouse/gh1/live", headers=h).json()["controller"]["debug_mode"] is None


def test_flag_file_shows_in_health_and_live(rig, flag):
    turn_on(flag)
    h = rig.login()
    d = rig.client.get("/health").json()["debug_mode"]
    assert d == {"on": True, "since": iso(debugmode.parse_iso("2026-12-17T04:20:00Z")), "by": "jp", "note": "checking relay IN6"}
    assert rig.client.get("/greenhouse/gh1/live", headers=h).json()["controller"]["debug_mode"]["note"] == "checking relay IN6"
    flag.unlink()
    assert rig.client.get("/health").json()["debug_mode"] is None


def test_a_flag_that_is_not_json_still_counts(rig, flag):
    flag.write_text("on")
    assert rig.client.get("/health").json()["debug_mode"] == {"on": True, "since": None, "by": None, "note": None}


def test_commands_are_refused_at_once_in_plain_words(rig, flag):
    turn_on(flag)
    h = rig.login()
    cmd_id = str(uuid.uuid4())
    r = rig.client.post("/actuator/lights/command", json={"cmd_id": cmd_id, "action": "ON"}, headers=h).json()
    assert r["status"] == "REJECTED" and r["reason"] == "DEBUG_MODE"
    assert r["message"].startswith("Grow lights: not switched on — debug mode is on")
    assert "sudo ghctl debug off" in r["message"] and "DEBUG_MODE" not in r["message"]
    assert rig.hal.outputs.get("lights") is not True
    with rig.db.session() as s:
        row = s.get(Command, cmd_id)
        assert row.status == "REJECTED" and row.status_reason == "DEBUG_MODE" and row.resolved_at is not None
    stop = rig.client.post("/actuator/all/command", json={"action": "ESTOP"}, headers=h).json()
    assert stop["reason"] == "DEBUG_MODE" and stop["message"].startswith("Emergency stop: emergency stop not done")


def test_record_copies_the_state_for_the_cloud_and_the_audit_log(tmp_path):
    cl = Rig(tmp_path, role="cloud")
    assert debugmode.status(cl.db, "cloud") is None
    debugmode.record(cl.db, True, by="jp", note="x" * 300, since="2026-12-17T04:20:00Z")
    st = debugmode.status(cl.db, "cloud")
    assert st["on"] and st["by"] == "jp" and len(st["note"]) == debugmode.NOTE_MAX
    assert cl.client.get("/health").json()["debug_mode"]["by"] == "jp"
    debugmode.record(cl.db, False, by="jp")
    assert cl.db.kv_get(debugmode.KV_KEY) == "{}"        # replaced on the cloud by the next sync, not left behind
    assert debugmode.status(cl.db, "cloud") is None
    with cl.db.session() as s:
        acts = [a.action for a in s.query(AuditLog).order_by(AuditLog.id).all()]
    assert acts[-2:] == ["DEBUG_MODE_ON", "DEBUG_MODE_OFF"]


def test_push_says_debug_mode_instead_of_power_or_internet(cloud):  # noqa: F811
    cl = cloud
    subscribe(cl)
    clock = {"now": utcnow()}
    cl.push._now = lambda: clock["now"]
    cl.db.kv_set(cloudmod.CONTROLLER_STATUS_KEY, json.dumps({"online": True, "ts": iso(clock["now"]), "cycle_s": 30}))
    assert cl.push.check_controller() is None
    debugmode.record(cl.db, True, by="jp", note="servo wiring")
    clock["now"] += timedelta(minutes=6)
    m = cl.push.check_controller()
    assert m.title == "Greenhouse controller in debug mode"
    assert "by jp" in m.body and "(servo wiring)" in m.body and "sudo ghctl debug off" in m.body
    assert cl.push.check_controller() is None                 # said once


def test_units_wrapper_and_script_agree():
    for unit in ("greenhouse-control", "greenhouse-sensors"):
        text = (REPO / "deploy" / "systemd" / f"{unit}.service").read_text()
        assert f"ConditionPathExists=!{debugmode.DEFAULT_FLAG}" in text
    for unit in ("greenhouse-api", "greenhouse-sync"):   # the app, the display and the cloud keep working
        assert "debug-mode" not in (REPO / "deploy" / "systemd" / f"{unit}.service").read_text()
    setup = (REPO / "deploy" / "pi-setup.sh").read_text()
    assert 'exec /usr/local/sbin/greenhouse-debug "$@"' in setup
    assert "deploy/debug/greenhouse-debug" in setup
    script = REPO / "deploy" / "debug" / "greenhouse-debug"
    text = script.read_text()
    assert f"FLAG={debugmode.DEFAULT_FLAG}" in text and "debug-record" in text
    assert subprocess.run(["bash", "-n", str(script)]).returncode == 0
