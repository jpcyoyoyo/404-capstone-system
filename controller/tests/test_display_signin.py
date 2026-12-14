"""Sign-in on the greenhouse display (14 Dec 2026): the display uses the same accounts and command
rules as the phone app; its sign-in is marked "via display", and wrong passwords pause sign-in."""
from __future__ import annotations

import jwt
from sqlalchemy import select

from greenhouse.models import AuditLog

from .test_api import Rig

PW = "password123"


def bearer(t):
    return {"Authorization": f"Bearer {t}"}


def login(rig, email="admin@test.ph", password=PW, client="display"):
    body = {"email": email, "password": password, **({"client": client} if client else {})}
    return rig.client.post("/auth/login", json=body)


def audits(rig, action):
    with rig.db.session() as s:
        return [(a.actor, a.detail) for a in s.execute(select(AuditLog).where(AuditLog.action == action)).scalars()]


def test_display_sign_in_is_marked_in_the_tokens_and_the_activity_log(tmp_path):
    rig = Rig(tmp_path)
    r = login(rig)
    assert r.status_code == 200, r.text
    t = r.json()
    for tok in (t["access_token"], t["refresh_token"]):
        assert jwt.decode(tok, "test-secret", algorithms=["HS256"])["via"] == "display"
    assert audits(rig, "login") == [("admin@test.ph", {"via": "display"})]
    # a renewal keeps the mark
    again = rig.client.post("/auth/refresh", json={"refresh_token": t["refresh_token"]}).json()
    assert jwt.decode(again["access_token"], "test-secret", algorithms=["HS256"])["via"] == "display"
    # signing out on the display says so too
    rig.client.post("/auth/logout", headers=bearer(again["access_token"]))
    assert audits(rig, "logout") == [("admin@test.ph", {"via": "display"})]


def test_a_phone_sign_in_is_not_marked(tmp_path):
    rig = Rig(tmp_path)
    t = login(rig, client=None).json()
    assert "via" not in jwt.decode(t["access_token"], "test-secret", algorithms=["HS256"])
    assert audits(rig, "login") == [("admin@test.ph", None)]


def test_an_unknown_client_name_is_refused(tmp_path):
    rig = Rig(tmp_path)
    assert login(rig, client="toaster").status_code == 422


def test_display_admin_can_command_and_display_viewer_cannot(tmp_path):
    rig = Rig(tmp_path)
    admin = login(rig).json()["access_token"]
    viewer = login(rig, "viewer@test.ph").json()["access_token"]
    body = {"cmd_id": "kiosk-1", "action": "OFF", "ts": "2026-12-14T00:00:00Z"}
    assert rig.client.post("/actuator/fan_exhaust/command", json=body, headers=bearer(viewer)).status_code == 403
    assert rig.client.post("/actuator/fan_exhaust/command", json=body, headers=bearer(admin)).status_code == 200


def test_five_wrong_passwords_pause_sign_in_for_that_account_on_that_device(tmp_path):
    rig = Rig(tmp_path)
    clock = [1000.0]
    rig.app.state.sign_in_pause.clock = lambda: clock[0]
    for _ in range(4):
        assert login(rig, password="nope").status_code == 401
    fifth = login(rig, password="nope")
    assert fifth.status_code == 429
    assert "paused for 5 minutes" in fifth.json()["detail"]
    # even the right password waits out the pause
    right = login(rig)
    assert right.status_code == 429 and "minute" in right.json()["detail"]
    # another account is not affected
    assert login(rig, "viewer@test.ph").status_code == 200
    assert audits(rig, "login_paused") == [("admin@test.ph", {"via": "display"})]
    clock[0] += 5 * 60 + 1
    assert login(rig).status_code == 200


def test_wrong_tries_spread_out_do_not_pause(tmp_path):
    rig = Rig(tmp_path)
    clock = [0.0]
    rig.app.state.sign_in_pause.clock = lambda: clock[0]
    for _ in range(8):
        assert login(rig, password="nope").status_code == 401
        clock[0] += 3 * 60          # one every 3 minutes: never 5 within 10 minutes
    assert login(rig).status_code == 200


def test_a_good_sign_in_clears_earlier_wrong_tries(tmp_path):
    rig = Rig(tmp_path)
    for _ in range(4):
        login(rig, password="nope")
    assert login(rig).status_code == 200
    for _ in range(4):
        assert login(rig, password="nope").status_code == 401
