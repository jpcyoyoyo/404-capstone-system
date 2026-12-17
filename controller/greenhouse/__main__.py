"""Command line: `greenhouse <command>` (or `python -m greenhouse <command>`).

  init-db [--sim]          create tables, load the registry, (--sim: seed simulator calibrations)
  create-user EMAIL        add or reset an account (prompts for the password)
  api | sensors | control | sync | sim-nodes    run one service (systemd runs each separately)
  push keys                make a key pair for Web Push (cloud server: GH_VAPID_PRIVATE_KEY)
  dev                      everything in one process against the simulator — no broker, no hardware
  schema-sql               print the MySQL DDL
  hw …                     bench and commissioning checks (see greenhouse/hwcheck.py)
  cloud status|setup|test  connection to the cloud server (required in production)
  cloud keep-as-backup     move the main server to the backup place (then set up the new one)
  cloud remove-backup      stop sending to the backup server
  cloud resend [--backup]  send that server the whole history again (after its database was emptied)
  stage                    the growth stage and its schedule
  debug-status             whether debug mode is on (turn it on/off with: sudo ghctl debug on|off)
  debug-record on|off      used by greenhouse-debug: copy the state to the database and the audit log
"""
from __future__ import annotations

import argparse
import getpass
import logging
import os
import signal
import sys
import threading

from .config import Settings, get_settings
from .db import Database
from .registry import load_registry
from .seed import create_user, sync_registry
from .timeutil import iso, set_local_tz, utcnow

log = logging.getLogger("greenhouse")


def _setup(settings: Settings):
    logging.basicConfig(level=os.environ.get("GH_LOG_LEVEL", "INFO"),
                        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    reg = load_registry(settings.registry_path)
    set_local_tz(reg.timezone)
    db = Database(settings.database_url)
    db.create_all()
    sync_registry(db, reg)
    return reg, db


def _seed_sim_calibrations(db: Database, reg) -> int:
    from sqlalchemy import select

    from .hal.sim import sim_calibrations
    from .models import Calibration, Sensor
    n = 0
    with db.session() as s:
        have = {c.sensor_id for c in s.execute(select(Calibration)).scalars().all()}
        for sid, consts in sim_calibrations(reg).items():
            if sid not in have:
                s.add(Calibration(sensor_id=sid, constants=consts, performed_by="simulator", note="simulator defaults"))
                row = s.get(Sensor, sid)
                if row:
                    row.calibrated_at = utcnow()
                n += 1
    return n


def _wait_forever(stoppers) -> None:
    ev = threading.Event()

    def _stop(*_):
        for s in stoppers:
            try:
                s()
            except Exception:
                pass
        ev.set()
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)
    ev.wait()


def _bus(settings, name, will=None):
    from .bus import make_bus
    b = make_bus(settings, f"greenhouse-{name}-{os.getpid()}", will=will)
    b.start()
    return b


def _power_cli(args, settings, reg, db) -> None:
    from .power import PowerMonitor, fmt_duration, list_events
    from .timeutil import local_time_of
    if args.power_cmd == "scan":
        from .bus import Topics
        from .clock import AlwaysTrusted, ClockCheck
        from .services.common import AlertManager
        clock = ClockCheck(settings.clock_check) if settings.hal == "pi" else AlwaysTrusted()
        if not clock.trusted():
            sys.exit(f"the clock is not trusted yet ({clock.reason}); try again once it is")
        try:
            bus = _bus(settings, "power-scan")
        except Exception:
            bus = None
        alerts = AlertManager(db, bus, Topics(reg.greenhouse_id), owner="power") if bus else None
        mon = PowerMonitor(db, alerts, clock, undervolt=False)
        new = mon.scan() + mon.scan_gaps()
        print(f"{len(new)} new event(s) recorded" + (":" if new else "; nothing new in the journal or the readings"))
        for ev in new:
            print("  " + ev.message)
        if bus:
            bus.stop()
        return
    if args.power_cmd == "add":
        from datetime import datetime, timezone
        from .power import add_manual
        from .timeutil import local_tz

        def _utc(v):
            if not v:
                return None
            return datetime.fromisoformat(v).replace(tzinfo=local_tz()).astimezone(timezone.utc).replace(tzinfo=None)
        went, back = _utc(args.went), _utc(args.back)
        if went and went >= back:
            sys.exit("--went must be before --back")
        ev = add_manual(db, went, back, args.note)
        print("recorded: " + ev.message)
        return
    evs = list_events(db, args.days)
    if not evs:
        print(f"no power events in the last {args.days} days")
        return
    fmt = lambda d: local_time_of(d).strftime("%d %b %H:%M:%S") if d else "?"
    print(f"{'kind':<13} {'power went':<16} {'back':<16} {'off for':<12} message")
    for ev in evs:
        print(f"{ev.kind:<13} {fmt(ev.started_at):<16} {fmt(ev.ended_at):<16} {fmt_duration(ev.duration_s):<12} {ev.message}")
        note = (ev.detail or {}).get("note")
        if note:
            print(f"{'':<13} note: {note}")


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="greenhouse", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    i = sub.add_parser("init-db"); i.add_argument("--sim", action="store_true")
    u = sub.add_parser("create-user"); u.add_argument("email"); u.add_argument("--name", default=None)
    u.add_argument("--role", default="admin", choices=["admin", "viewer"]); u.add_argument("--password", default=None)
    a = sub.add_parser("api"); a.add_argument("--host", default="0.0.0.0"); a.add_argument("--port", type=int, default=8000)
    sub.add_parser("sensors"); sub.add_parser("control"); sub.add_parser("sync")
    sn = sub.add_parser("sim-nodes"); sn.add_argument("--interval", type=float, default=30.0)
    d = sub.add_parser("dev"); d.add_argument("--host", default="0.0.0.0"); d.add_argument("--port", type=int, default=8000)
    d.add_argument("--interval", type=float, default=10.0, help="simulated node publish interval (s)")
    d.add_argument("--cycle", type=float, default=10.0, help="control cycle (s); 30 in production")
    sub.add_parser("schema-sql")
    c = sub.add_parser("cloud", help="connection to the cloud server")
    csub = c.add_subparsers(dest="cloud_cmd", required=True)
    csub.add_parser("status")
    cs = csub.add_parser("setup", help="save the server address and sync token (tests them first)")
    cs.add_argument("url", help="e.g. https://greenhouse.example.com")
    cs.add_argument("--token", default=None, help="GH_SYNC_TOKEN from the server's cloud.env (prompted if omitted)")
    cs.add_argument("--force", action="store_true", help="save even if the test fails")
    cs.add_argument("--backup", action="store_true", help="set the backup server instead of the main one")
    ct = csub.add_parser("test")
    ct.add_argument("--backup", action="store_true", help="test the backup server")
    csub.add_parser("keep-as-backup", help="move the main server (address and token) to the backup place")
    csub.add_parser("remove-backup", help="stop sending to the backup server")
    cr = csub.add_parser("resend", help="send the whole history again to the main (or --backup) server")
    cr.add_argument("--backup", action="store_true")
    sub.add_parser("stage")
    pu = sub.add_parser("push", help="Web Push notifications from the cloud server")
    pusub = pu.add_subparsers(dest="push_cmd", required=True)
    pusub.add_parser("keys", help="make a new key pair; the private key goes in GH_VAPID_PRIVATE_KEY on the cloud server")
    pw = sub.add_parser("power", help="power cuts, restarts and supply dips (logged automatically)")
    pwsub = pw.add_subparsers(dest="power_cmd", required=True)
    pl = pwsub.add_parser("list", help="the logged events"); pl.add_argument("--days", type=int, default=30)
    pwsub.add_parser("scan", help="look through the journal now and record any cut not yet logged")
    pa = pwsub.add_parser("add", help="record a cut by hand (local time), e.g. one found from a gap in the readings")
    pa.add_argument("--went", default=None, help='when the power went, e.g. "2026-11-17 05:31:10" (omit if unknown)')
    pa.add_argument("--back", required=True, help='when it came back, e.g. "2026-11-17 05:36:50"')
    pa.add_argument("--note", default="", help="where the times came from")
    sub.add_parser("debug-status", help="is debug mode on? (sudo ghctl debug on|off switches it)")
    dr = sub.add_parser("debug-record", help=argparse.SUPPRESS)
    dr.add_argument("state", choices=["on", "off"])
    dr.add_argument("--by", default="")
    dr.add_argument("--note", default="")
    dr.add_argument("--since", default=None)
    from . import hwcheck
    hwcheck.add_parser(sub)
    args = p.parse_args(argv)
    settings = get_settings()

    if args.cmd == "schema-sql":
        from sqlalchemy import create_mock_engine
        from sqlalchemy.schema import CreateIndex, CreateTable

        from .models import Base
        eng = create_mock_engine("mysql+pymysql://", lambda *a, **k: None)
        print("-- MySQL 8 schema for the greenhouse controller (reference copy).\n"
              "-- `greenhouse init-db` creates the same tables; this file is for review and the manuscript.\n")
        for t in Base.metadata.sorted_tables:
            print(str(CreateTable(t).compile(eng)).strip() + ";")
            for ix in sorted(t.indexes, key=lambda i: i.name or ""):
                print(str(CreateIndex(ix).compile(eng)).strip() + ";")
            print()
        return

    if args.cmd == "push":   # needs no database: makes a key pair for the cloud server (greenhouse/push.py)
        from .push import generate_keys
        private, public = generate_keys()
        print("New key pair for Web Push notifications. The private key is a secret: put it only in the cloud\n"
              "server's settings (Railway: Variables; VPS: cloud.env) and do not save it anywhere else.\n")
        print(f"GH_VAPID_PRIVATE_KEY={private}\n")
        print(f"Public key (the server works it out and gives it to browsers; nothing to set): {public}")
        return

    reg, db = _setup(settings)

    if args.cmd == "hw":
        hwcheck.run(args, settings, reg, db)
        return

    if args.cmd == "cloud":
        _cloud_cli(args, settings, db)
        return

    if args.cmd == "power":
        _power_cli(args, settings, reg, db)
        return

    if args.cmd in ("debug-status", "debug-record"):
        from . import debugmode
        if args.cmd == "debug-record":
            debugmode.record(db, args.state == "on", by=args.by, note=args.note, since=args.since)
            print(f"debug mode {args.state}: recorded for the app, the display and the cloud server")
            return
        st = debugmode.status(db, settings.role)
        if not st:
            print("debug mode: off (automatic control runs)")
        else:
            print(f"debug mode: ON since {st['since'] or 'unknown'}" + (f" by {st['by']}" if st["by"] else "")
                  + (f" — {st['note']}" if st["note"] else ""))
            print("  greenhouse-control and greenhouse-sensors stay stopped, even after a restart.")
            print("  End it with: sudo ghctl debug off")
        return

    if args.cmd == "stage":
        from . import stages
        i = stages.info(db, reg)
        names = {st.id: st.name for st in reg.stages}
        print(f"stage:   {names[i['stage_id']]} — day {i['day']} of {i['stage_days']} (started {i['started_on']})")
        print(f"crop:    day {i['crop_day']} of {i['crop_days']}")
        print(f"mode:    {i['mode']}" + (f" — {names[i['next_stage_id']]} starts on {i['next_change_on']}" if i["next_change_on"] else ""))
        print("days:    " + ", ".join(f"{names[k]} {i['days'][k]}" for k in i["order"]))
        if i["harvest_due"]:
            print("HARVEST DUE — start a new crop from the app (Thresholds → Growth stage)")
        return

    if args.cmd == "init-db":
        n = _seed_sim_calibrations(db, reg) if args.sim else 0
        print(f"database ready ({settings.database_url.split('@')[-1]}); {len(reg.sensors)} sensors, "
              f"{len(reg.actuators)} actuators" + (f"; {n} simulator calibrations" if args.sim else ""))
        return

    if args.cmd == "create-user":
        pw = args.password
        while not pw:
            pw = getpass.getpass("Password (min 8 chars, nothing shows while typing): ")
            if len(pw) < 8:
                print(f"  that was {len(pw)} characters; it needs at least 8 — try again")
                pw = ""
            elif getpass.getpass("Type it again: ") != pw:
                print("  the two passwords did not match — try again")
                pw = ""
        u = create_user(db, args.email, pw, args.name or args.email.split("@")[0], args.role)
        print(f"saved {u.email} ({u.role})")
        return

    from .bus import Topics
    topics = Topics(reg.greenhouse_id)

    if args.cmd == "api":
        import uvicorn

        from .services.api import create_app
        bus = _bus(settings, "api")
        uvicorn.run(create_app(settings, reg, db, bus), host=args.host, port=args.port, log_level="info")
        return

    if args.cmd == "sensors":
        from .clock import AlwaysTrusted, ClockCheck
        from .hal import make_hal
        from .services.sensors import SensorService
        bus = _bus(settings, "sensors")
        clock = ClockCheck(settings.clock_check) if settings.hal == "pi" else AlwaysTrusted()
        svc = SensorService(reg, db, bus, make_hal(settings.hal, reg, outputs=False),  # outputs belong to greenhouse-control
                            clock=clock)
        svc.start()
        stoppers = [svc.stop, bus.stop]
        if settings.hal == "pi":   # power cuts are read from the Pi's journal (greenhouse/power.py)
            from .bus import Topics
            from .power import PowerMonitor
            from .services.common import AlertManager
            power = PowerMonitor(db, AlertManager(db, bus, Topics(reg.greenhouse_id), owner="power"), clock)
            power.start()
            stoppers.insert(0, power.stop)
        _wait_forever(stoppers)
        return

    if args.cmd == "control":
        from .hal import make_hal
        from .services.control import ControlService
        bus = _bus(settings, "control", will=(topics.status, {"online": False}))
        hal = make_hal(settings.hal, reg)
        svc = ControlService(reg, db, bus, hal, cycle_s=settings.cycle_s_override, network_mode=settings.network_mode,
                             settings=settings)
        svc.start()

        def _shutdown():
            svc.stop()
            bus.publish(topics.status, {"online": False, "ts": iso(utcnow())}, retain=True, qos=1)
            hal.close()
            bus.stop()
        _wait_forever([_shutdown])
        return

    if args.cmd == "sync":
        from .services.sync import SyncService
        # Runs even before the server is set up: it then records "not set up" every pass (the control
        # service raises CLOUD_NOT_CONFIGURED) and starts uploading as soon as a server is saved.
        svc = SyncService(db, interval_s=settings.sync_interval_s, settings=settings)
        svc.start()
        _wait_forever([svc.stop])
        return

    if args.cmd == "sim-nodes":
        from .hal.sim import Environment
        from .services.simnodes import SimNodes
        bus = _bus(settings, "simnodes")
        svc = SimNodes(reg, bus, Environment(reg), args.interval)
        svc.start()
        _wait_forever([svc.stop, bus.stop])
        return

    if args.cmd == "dev":
        run_dev(settings, reg, db, args)


def _cloud_cli(args, settings: Settings, db) -> None:
    from . import cloud
    from .models import AuditLog
    backup = bool(getattr(args, "backup", False))
    which = "backup server" if backup else "cloud server"

    def audit(action: str, detail: dict) -> None:
        with db.session() as s:
            s.add(AuditLog(actor="ghctl", action=action, target="cloud", detail=detail))

    if args.cloud_cmd == "status":
        st = cloud.state(db, settings)
        words = {"ok": "connected", "waiting": "set up — waiting for the first upload", "error": "NOT REACHABLE",
                 "not_configured": "NOT SET UP (required)"}
        print(f"cloud server:  {words.get(st['health'], st['health'])}")
        print(f"address:       {st['url'] or '—'}  (from {st['source'] or 'nowhere'})")
        print(f"last upload:   {st['last_ok_at'] or 'never'}" + (f" — {st['last_rows']} rows" if st.get("last_rows") is not None else ""))
        if st.get("last_error"):
            print(f"last problem:  {st['last_error']}")
        b = cloud.state(db, settings, backup=True)
        if b["configured"]:
            bw = {**words, "not_configured": "not set"}
            print(f"\nbackup server: {bw.get(b['health'], b['health'])}")
            print(f"address:       {b['url']}  (from {b['source']})")
            print(f"last upload:   {b['last_ok_at'] or 'never'}" + (f" — {b['last_rows']} rows" if b.get("last_rows") is not None else ""))
            if b.get("last_error"):
                print(f"last problem:  {b['last_error']}")
        else:
            print("\nbackup server: none")
        if st["health"] == "not_configured":
            print("\nSet it up:  sudo ghctl cloud setup https://<server address>")
        return
    if args.cloud_cmd == "keep-as-backup":
        try:
            b = cloud.keep_as_backup(db, settings)
        except ValueError as e:
            sys.exit(str(e))
        audit("cloud_kept_as_backup", {"url": b.url})
        print(f"{b.url} is now the backup server (it keeps its place in the upload).\n"
              "The main place is empty: set up the new server now, e.g.\n"
              "  sudo ghctl cloud setup https://<new server address>")
        return
    if args.cloud_cmd == "remove-backup":
        b = cloud.get_backup_config(db, settings)
        if b.source == "env":
            sys.exit("the backup server comes from GH_CLOUD_BACKUP_URL in /etc/greenhouse/greenhouse.env: remove it there")
        cloud.clear_backup_config(db)
        audit("cloud_backup_removed", {"url": b.url})
        print("backup server removed" if b.url else "there was no backup server")
        return
    if args.cloud_cmd == "resend":
        cfg = cloud.get_backup_config(db, settings) if backup else cloud.get_config(db, settings)
        if not cfg.configured:
            sys.exit(f"no {which} set")
        from .services.sync import resend_all
        resend_all(db, cfg.url)
        audit("cloud_resend", {"url": cfg.url})
        print(f"{cfg.url} will get the whole history again over the next passes (the server keeps no duplicates)")
        return
    if args.cloud_cmd == "test":
        cfg = cloud.get_backup_config(db, settings) if backup else cloud.get_config(db, settings)
        if not cfg.configured:
            sys.exit(f"no {which} set — run: sudo ghctl cloud setup{' --backup' if backup else ''} https://<server address>")
        res = cloud.test_connection(cfg.url, cfg.token)
    else:
        token = args.token
        while not token:
            token = getpass.getpass("Sync token (GH_SYNC_TOKEN in the server's settings; nothing shows while typing): ").strip()
        try:
            url = cloud.normalise_url(args.url)
        except ValueError as e:
            sys.exit(str(e))
        res = cloud.test_connection(url, token)
    for st in res["steps"]:
        print(f"  {'OK  ' if st['ok'] else 'FAIL'}  {st['step']}: {st['detail']}")
    if args.cloud_cmd == "setup":
        if not res["ok"] and not args.force:
            sys.exit("not saved — fix the problem above, or add --force to save anyway")
        try:
            if backup:
                cloud.save_backup_config(db, url, token)
            else:
                cloud.save_config(db, url, token, settings)
        except ValueError as e:
            sys.exit(str(e))
        audit("cloud_backup_configured" if backup else "cloud_configured", {"url": url, "tested": res["ok"]})
        print(f"saved as the {which}: {url}. greenhouse-sync starts uploading within a minute "
              "(check: sudo ghctl cloud status)")
    elif not res["ok"]:
        sys.exit(1)


def run_dev(settings: Settings, reg, db, args) -> None:
    """All services in one process on the simulator. Uses MQTT if GH_MQTT_HOST points at a broker,
    otherwise an in-memory bus (the app then uses REST polling instead of WebSocket)."""
    import uvicorn

    from .bus import Topics
    from .hal.sim import Environment, SimHal
    from .models import User
    from .services.api import create_app
    from .services.control import ControlService
    from .services.sensors import SensorService
    from .services.simnodes import SimNodes

    if "GH_MQTT_HOST" not in os.environ:
        settings.mqtt_host = "memory"
    settings.enable_sim_api = True
    n = _seed_sim_calibrations(db, reg)
    with db.session() as s:
        has_users = s.query(User).count() > 0
    if not has_users:
        create_user(db, "admin@greenhouse.local", "greenhouse", "Dev Administrator", "admin")
        print("\n  Dev login:  admin@greenhouse.local  /  greenhouse\n")
    topics = Topics(reg.greenhouse_id)
    env = Environment(reg)
    bus = _bus(settings, "dev", will=(topics.status, {"online": False}))
    hal = SimHal(reg, env)
    sensors = SensorService(reg, db, bus, hal)
    control = ControlService(reg, db, bus, hal, cycle_s=args.cycle, network_mode="dev")
    nodes = SimNodes(reg, bus, env, args.interval)
    sensors.start()
    nodes.start()
    control.start()
    log.info("dev mode: %s, %d simulator calibrations seeded; API on http://%s:%d (docs at /docs)",
             "MQTT " + settings.mqtt_host if settings.mqtt_host != "memory" else "in-memory bus", n, args.host, args.port)
    uvicorn.run(create_app(settings, reg, db, bus), host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
