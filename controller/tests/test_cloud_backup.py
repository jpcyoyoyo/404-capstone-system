"""A main and a backup cloud server (14 Dec 2026, the move to Hostinger with Railway kept as backup).

Each server has its own upload marks, so a new server gets the whole history, the backup keeps its
place, and the backup is still fed while the main server is down."""
from __future__ import annotations

from datetime import timedelta

from sqlalchemy import func, select

from greenhouse import cloud
from greenhouse.models import SYNCED_APPEND_TABLES, KeyValue, SensorReading
from greenhouse.services import sync as syncmod
from greenhouse.services.sync import SyncService
from greenhouse.timeutil import utcnow

from .test_api import Rig

TOKEN = "sync-tok-0123456789abcdef"
A, B = "https://greenhouse-a.up.railway.app", "https://greenhouse.example.com"


def _add_readings(db, n):
    now = utcnow()
    with db.session() as s:
        s.add_all([SensorReading(sensor_id="temp_z1_01", value=20 + i % 10, raw=1.0, unit="°C", quality="VALID",
                                 recorded_at=now - timedelta(seconds=n - i)) for i in range(n)])


def _count(db):
    with db.session() as s:
        return s.execute(select(func.count()).select_from(SensorReading)).scalar()


class _Server:
    """A cloud replica plus a record of the readings rows posted to it."""

    def __init__(self, tmp_path, name):
        self.rig = Rig(tmp_path / name, role="cloud")
        self.readings_posted = 0
        self.down = False

    def post(self, table, rows):
        if self.down:
            raise TimeoutError("The read operation timed out")
        if table == "sensor_readings":
            self.readings_posted += len(rows)
        r = self.rig.client.post("/sync/ingest", json={"table": table, "rows": rows},
                                 headers={"Authorization": "Bearer sync-tok"})
        assert r.status_code == 200, r.text


def _rigs(tmp_path):
    for d in ("pi", "a", "b"):
        (tmp_path / d).mkdir()
    pi = Rig(tmp_path / "pi")
    return pi, _Server(tmp_path, "a"), _Server(tmp_path, "b")


def _as_before_the_change(pi, server_url):
    """Turn per-server marks into the single marks the code used before 14 Dec 2026."""
    sid = cloud.server_id(server_url)
    for m in SYNCED_APPEND_TABLES:
        k = syncmod.sent_key(sid, m.__tablename__)
        pi.db.kv_set(syncmod.LEGACY_PREFIX + m.__tablename__, pi.db.kv_get(k) or "")
        pi.db.kv_set(k, "")


def test_move_to_a_new_main_server_with_the_old_one_kept_as_backup(tmp_path):
    pi, a, b = _rigs(tmp_path)
    _add_readings(pi.db, 300)
    # Before the change: the Pi uploaded everything to Railway (server A) with the single marks.
    SyncService(pi.db, A, TOKEN, post=a.post).sync_once()
    _as_before_the_change(pi, A)
    assert _count(a.rig.db) == 300
    a.readings_posted = 0

    # New code, same server: the old marks go to A, so only new rows are sent.
    cloud.save_config(pi.db, A, TOKEN)
    _add_readings(pi.db, 50)
    SyncService(pi.db, settings=pi.settings, post=a.post).run_pass()      # A is still the main server
    assert a.readings_posted == 50 and _count(a.rig.db) == 350
    assert all(not pi.db.kv_get(syncmod.LEGACY_PREFIX + m.__tablename__) for m in SYNCED_APPEND_TABLES)

    # Move: A becomes the backup (its token is not typed again), B the main server.
    cloud.keep_as_backup(pi.db, pi.settings)
    assert not cloud.get_config(pi.db, pi.settings).configured
    assert cloud.get_backup_config(pi.db, pi.settings).url == A
    cloud.save_config(pi.db, B, TOKEN)
    _add_readings(pi.db, 20)
    a.readings_posted = 0
    svc = SyncService(pi.db, settings=pi.settings, post=b.post, backup_post=a.post)
    svc.run_pass()
    assert _count(b.rig.db) == 370 and b.readings_posted == 370      # the new server gets the whole history
    assert a.readings_posted == 20 and _count(a.rig.db) == 370       # the backup keeps its place
    st = cloud.state(pi.db, pi.settings)
    assert st["url"] == B and st["health"] == "ok"
    assert st["backup"]["url"] == A and st["backup"]["health"] == "ok"
    assert b.rig.login()                                             # sign-in works on the new server

    # Main server down: the backup is still fed; only the main server's status shows the problem.
    b.down = True
    _add_readings(pi.db, 5)
    a.readings_posted = 0
    svc.run_pass()
    assert a.readings_posted == 5 and _count(a.rig.db) == 375
    st = cloud.state(pi.db, pi.settings)
    assert "timed out" in st["last_error"] and st["backup"]["last_error"] is None
    b.down = False
    svc.run_pass()
    assert _count(b.rig.db) == 375                                   # catches up when it is back


def test_backup_down_does_not_touch_the_main_server_or_its_alert(tmp_path):
    pi, a, b = _rigs(tmp_path)
    _add_readings(pi.db, 10)
    cloud.save_config(pi.db, B, TOKEN)
    cloud.save_backup_config(pi.db, A, TOKEN)
    a.down = True
    SyncService(pi.db, settings=pi.settings, post=b.post, backup_post=a.post).run_pass()
    st = cloud.state(pi.db, pi.settings)
    assert st["health"] == "ok" and st["backup"]["health"] == "error"
    assert cloud.alert_condition(pi.db, pi.settings, utcnow()) is None   # a backup problem raises no alert


def test_resend_sends_the_whole_history_again_without_duplicates(tmp_path):
    pi, a, _ = _rigs(tmp_path)
    _add_readings(pi.db, 40)
    cloud.save_config(pi.db, A, TOKEN)
    svc = SyncService(pi.db, settings=pi.settings, post=a.post)
    svc.run_pass()
    a.readings_posted = 0
    syncmod.resend_all(pi.db, A)
    svc.run_pass()
    assert a.readings_posted == 40 and _count(a.rig.db) == 40


def test_same_server_in_both_places_is_not_sent_twice(tmp_path):
    pi, a, _ = _rigs(tmp_path)
    _add_readings(pi.db, 5)
    cloud.save_config(pi.db, A, TOKEN)
    cloud.save_backup_config(pi.db, A + "/", TOKEN)
    SyncService(pi.db, settings=pi.settings, post=a.post, backup_post=a.post).run_pass()
    assert a.readings_posted == 5
    assert cloud.state(pi.db, pi.settings)["backup"]["last_error"] == "same server as the main one"


def test_upload_marks_and_tokens_stay_on_the_pi(tmp_path):
    pi, a, b = _rigs(tmp_path)
    pi.db.kv_set(syncmod.LEGACY_PREFIX + "sensor_readings", "0")
    cloud.save_config(pi.db, B, TOKEN)
    cloud.save_backup_config(pi.db, A, TOKEN)
    SyncService(pi.db, settings=pi.settings, post=b.post, backup_post=a.post).run_pass()
    for srv in (a, b):
        with srv.rig.db.session() as s:
            keys = {k.key for k in s.query(KeyValue).all()}
        assert not any(k.startswith(("cloud:", "sync:")) for k in keys)


def test_server_id_and_keep_as_backup_needs_a_main_server(tmp_path):
    assert cloud.server_id("https://Greenhouse.Example.com/") == "greenhouse.example.com"
    assert cloud.server_id("http://192.168.1.250:8000/x") == "192.168.1.250:8000"
    pi, _, _ = _rigs(tmp_path)
    try:
        cloud.keep_as_backup(pi.db, pi.settings)
        raise AssertionError("expected ValueError")
    except ValueError as e:
        assert "no main cloud server" in str(e)


def test_keep_as_backup_right_after_the_update_before_any_pass(tmp_path):
    """The update is pulled and the move made at once: the old marks still belong to Railway."""
    pi, a, b = _rigs(tmp_path)
    _add_readings(pi.db, 60)
    SyncService(pi.db, A, TOKEN, post=a.post).sync_once()
    _as_before_the_change(pi, A)
    cloud.save_config(pi.db, A, TOKEN)
    cloud.keep_as_backup(pi.db, pi.settings)
    cloud.save_config(pi.db, B, TOKEN)
    a.readings_posted = 0
    SyncService(pi.db, settings=pi.settings, post=b.post, backup_post=a.post).run_pass()
    assert b.readings_posted == 60 and a.readings_posted == 0


def test_new_main_server_set_directly_starts_from_the_beginning(tmp_path):
    pi, a, b = _rigs(tmp_path)
    _add_readings(pi.db, 30)
    SyncService(pi.db, A, TOKEN, post=a.post).sync_once()
    _as_before_the_change(pi, A)
    cloud.save_config(pi.db, A, TOKEN)
    cloud.save_config(pi.db, B, TOKEN)            # replaced, not kept as backup
    SyncService(pi.db, settings=pi.settings, post=b.post).run_pass()
    assert b.readings_posted == 30 and _count(b.rig.db) == 30


RAILWAY = "https://404-capstone-system-production.up.railway.app"   # the real 45-character host
HOSTINGER = "https://smartgreenhouse-tomasoppus.tech"


def test_upload_marks_fit_the_settings_key_column_for_long_hosts():
    """14 Dec 2026 on the Pi: keep-as-backup with the Railway address stopped with MySQL 1406 "Data
    too long for column 'key'" (cloud:sent:<45-character host>:sensor_readings is 72 characters)."""
    keys = set()
    for url in (RAILWAY, HOSTINGER, "https://" + "x" * 200 + ".example.com"):
        sid = cloud.server_id(url)
        for m in SYNCED_APPEND_TABLES:
            k = syncmod.sent_key(sid, m.__tablename__)
            assert len(k) <= 64, k
            assert k.startswith(syncmod.SENT_PREFIX) and k.endswith(":" + m.__tablename__)
            keys.add(k)
    assert len(keys) == 3 * len(SYNCED_APPEND_TABLES)      # no two servers or tables share a mark
    assert syncmod.sent_key(cloud.server_id(HOSTINGER), "sensor_readings") == \
        "cloud:sent:smartgreenhouse-tomasoppus.tech:sensor_readings"   # short hosts stay readable


def test_kv_refuses_keys_longer_than_the_column(tmp_path):
    import pytest
    (tmp_path / "pi").mkdir()
    pi = Rig(tmp_path / "pi")
    with pytest.raises(ValueError):
        pi.db.kv_set("k" * 65, "x")
    pi.db.kv_set("k" * 64, "x")
    assert pi.db.kv_get("k" * 64) == "x"


def test_railway_kept_as_backup_then_hostinger_gets_the_whole_history(tmp_path):
    """The Pi's real case: Railway (long host) with the old single marks, then keep-as-backup and
    setup of the Hostinger address."""
    pi, a, b = _rigs(tmp_path)
    _add_readings(pi.db, 200)
    SyncService(pi.db, RAILWAY, TOKEN, post=a.post).sync_once()
    _as_before_the_change(pi, RAILWAY)
    cloud.save_config(pi.db, RAILWAY, TOKEN)

    kept = cloud.keep_as_backup(pi.db, pi.settings)
    assert kept.url == RAILWAY
    cloud.save_config(pi.db, HOSTINGER, TOKEN)
    svc = SyncService(pi.db, HOSTINGER, TOKEN, post=b.post, backup_url=RAILWAY, backup_token=TOKEN,
                      backup_post=a.post)
    a.readings_posted = 0
    svc.run_pass()
    assert _count(b.rig.db) == 200 and b.readings_posted == 200    # Hostinger: the whole history
    assert a.readings_posted == 0                                   # Railway: nothing it already had


def test_setup_straight_to_hostinger_when_railway_is_gone(tmp_path):
    """Railway's trial ended (14 Dec 2026): setup replaces it without keep-as-backup."""
    pi, a, b = _rigs(tmp_path)
    _add_readings(pi.db, 120)
    SyncService(pi.db, RAILWAY, TOKEN, post=a.post).sync_once()
    _as_before_the_change(pi, RAILWAY)
    cloud.save_config(pi.db, RAILWAY, TOKEN)
    cloud.save_config(pi.db, HOSTINGER, TOKEN)
    SyncService(pi.db, HOSTINGER, TOKEN, post=b.post).run_pass()
    assert _count(b.rig.db) == 120 and b.readings_posted == 120
