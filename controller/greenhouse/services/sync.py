"""greenhouse-sync: replicates the controller's database to the cloud replica.

Small tables (zones, sensors, thresholds, alerts, accounts, …) are sent whole first, so a new
cloud server has its settings and sign-ins within the first minute. Append-only tables follow in
id order behind a per-table watermark, so an outage — or the backlog on a first connection —
simply resumes where it stopped: no gaps and no duplicates (the cloud upserts by primary key,
one statement per chunk of rows). The cloud is never authoritative (§1.1), with one exception:
accounts. Signing out, changing a password or editing an account on the cloud raises the account's
token_version there; the cloud then keeps that account when the Pi's older copy arrives and sends
it back in the reply, and the Pi takes it (``ingest_users``, ``apply_cloud_users``). Before 19 Nov
2026 the Pi's copy overwrote it every minute, which undid those changes and signed people out.
Signed-out devices (``revoked_sessions``) are merged both ways in the same way.

The cloud server is required in production: when it is not set up, or cannot be reached, each pass
records why (greenhouse/cloud.py) and the control service raises an alert. Nothing is lost while the
connection is down: the watermarks only move after the server has accepted a batch.

A second, backup server (``ghctl cloud keep-as-backup`` / ``setup --backup``) gets the same data in
the same pass, after the main one; it is tried even when the main server is down. Each server has
its own watermarks (``cloud:sent:<host>:<table>``, a hash in place of a long host; kept on the Pi), so a new server receives the
whole history, not only rows added after the switch (14 Dec 2026: before, one set of watermarks
``sync:<table>`` served whichever server was set, and a new server got no history).
"""
from __future__ import annotations

import hashlib
import json
import logging
import threading
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import inspect as sa_inspect, select

from ..db import Database
from ..models import SYNCED_APPEND_TABLES, SYNCED_SNAPSHOT_TABLES, Alert, KeyValue, RevokedSession, User
from ..timeutil import parse_iso, utcnow

log = logging.getLogger(__name__)
BATCH = 2000          # rows per request
UPSERT_CHUNK = 500    # rows per INSERT statement on the cloud side
TIMEOUT_S = 120       # a first upload into a cold cloud database can take a while
CLOUD_PREFIX = "cloud:"   # greenhouse/cloud.py PREFIX
SENT_PREFIX = "cloud:sent:"   # + "<host>:<table>": highest id that server has accepted
LEGACY_PREFIX = "sync:"       # before 14 Dec 2026: one watermark per table for whichever server was set


KV_KEY_MAX = 64   # models.KeyValue.key is VARCHAR(64)


def sent_key(server: str, table: str) -> str:
    """``cloud:sent:<host>:<table>``, or ``cloud:sent:#<hash>:<table>`` when the host is too long for
    the 64-character key column (Railway's 45-character host made ``keep-as-backup`` fail on the Pi
    with "Data too long for column 'key'", 14 Dec 2026)."""
    key = f"{SENT_PREFIX}{server}:{table}"
    if len(key) <= KV_KEY_MAX:
        return key
    return f"{SENT_PREFIX}#{hashlib.sha1(server.encode()).hexdigest()[:12]}:{table}"


def adopt_legacy_marks(db: Database, server: str) -> int:
    """Gives the old single watermarks to ``server`` (the main server when the new code first runs,
    which is the server they were counting for), then empties them. Returns how many moved."""
    moved = 0
    for model in SYNCED_APPEND_TABLES:
        old = db.kv_get(LEGACY_PREFIX + model.__tablename__)
        if old and not db.kv_get(sent_key(server, model.__tablename__)):
            db.kv_set(sent_key(server, model.__tablename__), old)
            moved += 1
        if old:
            db.kv_set(LEGACY_PREFIX + model.__tablename__, "")
    if moved:
        log.info("upload marks of the old single cloud connection given to %s", server)
    return moved


def resend_all(db: Database, url: str) -> None:
    """Forget what ``url``'s server has accepted, so the next passes send it the whole history again
    (e.g. after its database was emptied). The server upserts, so nothing is duplicated."""
    from ..cloud import server_id
    for model in SYNCED_APPEND_TABLES:
        db.kv_set(sent_key(server_id(url), model.__tablename__), "")


def _attrs(model):
    return [(a.key, a.columns[0]) for a in sa_inspect(model).column_attrs]


def row_to_dict(row) -> dict[str, Any]:
    out = {}
    for key, _ in _attrs(type(row)):
        v = getattr(row, key)
        out[key] = v.isoformat() if isinstance(v, datetime) else v
    return out


def dict_to_row(model, d: dict[str, Any]):
    kwargs = {}
    for key, col in _attrs(model):
        if key not in d:
            continue
        v = d[key]
        if v is not None and col.type.python_type is datetime:
            v = parse_iso(v)
        kwargs[key] = v
    return model(**kwargs)


def _values(model, d: dict[str, Any]) -> dict[str, Any]:
    """A sent row as column name → value, for a bulk INSERT."""
    out: dict[str, Any] = {}
    for key, col in _attrs(model):
        if key not in d:
            continue
        v = d[key]
        if v is not None and col.type.python_type is datetime:
            v = parse_iso(v)
        out[col.name] = v
    return out


MODELS = {m.__tablename__: m for m in SYNCED_APPEND_TABLES + SYNCED_SNAPSHOT_TABLES}


def ingest(db: Database, table: str, rows: list[dict[str, Any]]) -> int:
    """Upsert rows by primary key: one INSERT … ON DUPLICATE KEY UPDATE (MySQL) or ON CONFLICT
    (SQLite) per chunk, instead of a lookup and a write per row, which was too slow for the
    backlog of a first connection (it timed out on Railway, 14 Nov 2026)."""
    model = MODELS.get(table)
    if model is None:
        raise ValueError(f"table {table} is not replicated")
    if not rows:
        return 0
    t = model.__table__
    pk = [c.name for c in t.primary_key.columns]
    vals = [_values(model, d) for d in rows]
    cols = sorted(set().union(*(v.keys() for v in vals)))
    vals = [{c: v.get(c) for c in cols} for v in vals]    # same columns in every row
    with db.session() as s:
        dialect = s.get_bind().dialect.name
        if dialect not in ("mysql", "sqlite"):
            for d in rows:
                s.merge(dict_to_row(model, d))
            return len(rows)
        for i in range(0, len(vals), UPSERT_CHUNK):
            chunk = vals[i:i + UPSERT_CHUNK]
            if dialect == "mysql":
                from sqlalchemy.dialects.mysql import insert as mysql_insert
                stmt = mysql_insert(t).values(chunk)
                upd = {c: stmt.inserted[c] for c in cols if c not in pk}
                stmt = stmt.on_duplicate_key_update(upd or {pk[0]: stmt.inserted[pk[0]]})
            else:
                from sqlalchemy.dialects.sqlite import insert as sqlite_insert
                stmt = sqlite_insert(t).values(chunk)
                upd = {c: stmt.excluded[c] for c in cols if c not in pk}
                stmt = (stmt.on_conflict_do_update(index_elements=pk, set_=upd) if upd
                        else stmt.on_conflict_do_nothing(index_elements=pk))
            s.execute(stmt)
    return len(rows)


# What one side of an account can change and the other must take over.
ACCOUNT_FIELDS = ("name", "role", "active", "password_hash", "token_version")


def ingest_users(db: Database, rows: list[dict[str, Any]]) -> tuple[int, list[dict[str, Any]]]:
    """The Pi's accounts, on the cloud. An account whose token_version is higher here than in the
    Pi's copy was changed on the cloud: it is kept, and returned so the Pi can take it over."""
    ids = [r.get("id") for r in rows if r.get("id") is not None]
    with db.session() as s:
        here = {u.id: u for u in s.execute(select(User).where(User.id.in_(ids))).scalars()} if ids else {}
        newer = [{"id": u.id, "email": u.email, **{f: getattr(u, f) for f in ACCOUNT_FIELDS}}
                 for r in rows if (u := here.get(r.get("id"))) is not None
                 and u.token_version > int(r.get("token_version") or 0)]
    keep = {d["id"] for d in newer}
    n = ingest(db, "users", [r for r in rows if r.get("id") not in keep])
    return n + len(keep), newer


def apply_cloud_users(db: Database, rows: list[dict[str, Any]]) -> int:
    """On the Pi: take over accounts the cloud changed (a sign-out, a new password, an edit)."""
    n = 0
    with db.session() as s:
        for d in rows:
            u = s.get(User, d.get("id"))
            if u is None or u.email != d.get("email") or int(d.get("token_version") or 0) <= u.token_version:
                continue
            for f in ACCOUNT_FIELDS:
                if f in d:
                    setattr(u, f, d[f])
            n += 1
    if n:
        log.info("took over %d account change(s) made on the cloud server", n)
    return n


def _prune_revocations(s) -> None:
    """Signed-out sessions whose tokens have expired anyway are no longer needed."""
    from sqlalchemy import delete
    s.execute(delete(RevokedSession).where(RevokedSession.expires_at < utcnow()))


def ingest_revocations(db: Database, rows: list[dict[str, Any]]) -> tuple[int, list[dict[str, Any]]]:
    """Devices signed out on the Pi, on the cloud; returns those signed out on the cloud that the Pi
    has not listed yet, for the Pi to add (a sign-out on either server ends that device everywhere)."""
    n = ingest(db, "revoked_sessions", rows)
    sent = {r.get("sid") for r in rows}
    with db.session() as s:
        _prune_revocations(s)
        extra = [row_to_dict(r) for r in s.execute(select(RevokedSession)).scalars() if r.sid not in sent]
    return n, extra


def apply_cloud_revocations(db: Database, rows: list[dict[str, Any]]) -> int:
    """On the Pi: add the devices signed out on the cloud."""
    n = 0
    with db.session() as s:
        for d in rows:
            if d.get("sid") and s.get(RevokedSession, d["sid"]) is None:
                s.add(dict_to_row(RevokedSession, d))
                n += 1
    return n


class _Target:
    """One server to send to: address, token, the status key it reports in, and (tests) a stand-in."""

    def __init__(self, url: str, token: str, status_key: str, post=None):
        from ..cloud import server_id
        self.url, self.token, self.status_key, self.post = url.rstrip("/"), token, status_key, post
        self.server = server_id(self.url)


class SyncService:
    """Pushes the controller's data to the cloud server, and to a backup server if one is set.

    With ``settings`` the server addresses and tokens are looked up before every pass (database first,
    then the environment, see greenhouse/cloud.py), so a server set up from the app is used within a
    minute. ``cloud_url``/``token`` (and ``backup_url``/``backup_token``) fix them instead (tests,
    one-off runs); ``post``/``backup_post`` replace the HTTP request in tests."""

    def __init__(self, db: Database, cloud_url: str | None = None, token: str | None = None, interval_s: float = 60.0,
                 post=None, settings=None, backup_url: str | None = None, backup_token: str | None = None,
                 backup_post=None):
        self.db, self.interval_s, self.settings = db, interval_s, settings
        self.cloud_url = cloud_url.rstrip("/") if cloud_url else None
        self.token = token
        self.backup_url = backup_url.rstrip("/") if backup_url else None
        self.backup_token = backup_token
        self._fixed_post = post
        self._backup_post = backup_post
        self._stop = threading.Event()
        self.online = False
        self.backup_online = False
        self._warned_unconfigured = False

    def _resolve(self) -> bool:
        if self.settings is not None:
            from ..cloud import get_backup_config, get_config
            cfg = get_config(self.db, self.settings)
            self.cloud_url, self.token = (cfg.url.rstrip("/") if cfg.url else None), cfg.token
            b = get_backup_config(self.db, self.settings)
            self.backup_url, self.backup_token = (b.url.rstrip("/") if b.url else None), b.token
        return bool(self.cloud_url and self.token)

    def _main(self) -> _Target | None:
        from ..cloud import STATUS_KEY
        if not (self.cloud_url and self.token):
            return None
        t = _Target(self.cloud_url, self.token, STATUS_KEY, self._fixed_post)
        adopt_legacy_marks(self.db, t.server)
        return t

    def _backup(self) -> _Target | None:
        from ..cloud import BACKUP_STATUS_KEY
        if not (self.backup_url and self.backup_token):
            return None
        return _Target(self.backup_url, self.backup_token, BACKUP_STATUS_KEY, self._backup_post)

    def _post(self, table: str, rows: list[dict], target: _Target | None = None) -> dict | None:
        """Send one batch; returns the cloud's reply (JSON), if any."""
        target = target or self._main()
        if target.post is not None:
            return target.post(table, rows)
        return self._http_post(table, rows, target)

    def _http_post(self, table: str, rows: list[dict], target: _Target) -> dict | None:
        body = json.dumps({"table": table, "rows": rows}).encode()
        req = urllib.request.Request(f"{target.url}/sync/ingest", data=body, method="POST",
                                     headers={"Content-Type": "application/json", "Authorization": f"Bearer {target.token}"})
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:
            if r.status >= 300:
                raise RuntimeError(f"cloud returned {r.status}")
            try:
                return json.loads(r.read() or b"null")
            except ValueError:
                return None

    def sync_once(self, progress=None, target: _Target | None = None) -> int:
        """Send everything new to one server (the main one unless ``target`` is given).
        ``progress(rows)`` is called after each accepted request, so the status shows a long first
        upload moving instead of "waiting" until it has all gone."""
        target = target or self._main()
        if target is None:
            raise RuntimeError("no cloud server set")
        sent = 0

        def accepted(n: int) -> None:
            nonlocal sent
            sent += n
            if progress is not None:
                progress(n)

        for model in SYNCED_SNAPSHOT_TABLES:
            with self.db.session() as s:
                if model is RevokedSession:
                    _prune_revocations(s)
                q = select(model)
                if model is Alert:
                    q = q.where((Alert.resolved_at.is_(None)) | (Alert.raised_at > utcnow() - timedelta(days=7)))
                if model is KeyValue:   # the cloud tokens, upload marks and connection status stay on the Pi
                    q = q.where(~KeyValue.key.startswith(CLOUD_PREFIX)).where(~KeyValue.key.startswith(LEGACY_PREFIX))
                batch = [row_to_dict(r) for r in s.execute(q).scalars().all()]
            # Signed-out devices are asked for even when the Pi has none, so sign-outs on the cloud come back.
            if batch or model is RevokedSession:
                try:
                    reply = self._post(model.__tablename__, batch, target)
                except urllib.error.HTTPError as e:
                    if model is RevokedSession and e.code == 422:   # a cloud server from before 19 Nov 2026
                        log.debug("cloud server does not take signed-out devices yet; update it")
                        continue
                    raise
                if isinstance(reply, dict) and model is User and reply.get("users"):
                    apply_cloud_users(self.db, reply["users"])
                if isinstance(reply, dict) and model is RevokedSession and reply.get("revoked_sessions"):
                    apply_cloud_revocations(self.db, reply["revoked_sessions"])
                accepted(len(batch))
        for model in SYNCED_APPEND_TABLES:
            key = sent_key(target.server, model.__tablename__)
            while not self._stop.is_set():
                wm = int(self.db.kv_get(key, "0") or 0)
                with self.db.session() as s:
                    rows = s.execute(select(model).where(model.id > wm).order_by(model.id).limit(BATCH)).scalars().all()
                    batch = [row_to_dict(r) for r in rows]
                if not batch:
                    break
                self._post(model.__tablename__, batch, target)
                self.db.kv_set(key, str(batch[-1]["id"]))
                accepted(len(batch))
                if len(batch) < BATCH:
                    break
        return sent

    def _pass_to(self, target: _Target, was_online: bool, label: str) -> tuple[int, bool]:
        """One pass to one server with its bookkeeping. Returns (rows sent, online)."""
        from .. import cloud
        online = was_online

        def progress(rows: int) -> None:
            nonlocal online
            if not online:
                log.info("%s reachable (%s)", label, target.url)
            online = True
            cloud.record(self.db, ok=True, rows=rows, key=target.status_key)

        try:
            n = self.sync_once(progress, target)
        except Exception as e:
            if online:
                log.warning("%s unreachable (%s); will retry — local operation is unaffected", label, e)
            cloud.record(self.db, ok=False, error=_reason(e), key=target.status_key)
            return 0, False
        if not n:   # nothing new: still a successful pass
            if not online:
                log.info("%s reachable (%s)", label, target.url)
            online = True
            cloud.record(self.db, ok=True, rows=0, key=target.status_key)
        return n, online

    def run_pass(self) -> int | None:
        """One pass with bookkeeping for the app and the alerts: the main server, then the backup
        server (tried even when the main one is down). Returns rows sent to the main server, or None
        if no main server is set."""
        from .. import cloud
        configured = self._resolve()
        result: int | None
        if not configured:
            if not self._warned_unconfigured:
                log.warning("cloud server not set up — run `sudo ghctl cloud setup`, or use More → Settings → Cloud")
                self._warned_unconfigured = True
            cloud.record(self.db, ok=False, configured=False, error="not set up")
            self.online = False
            result = None
        else:
            self._warned_unconfigured = False
            result, self.online = self._pass_to(self._main(), self.online, "cloud")
            log.debug("synced %d rows", result)
        b = self._backup()
        if b is not None:
            if configured and b.server == cloud.server_id(self.cloud_url or ""):
                cloud.record(self.db, ok=False, error="same server as the main one", key=b.status_key)
            else:
                _, self.backup_online = self._pass_to(b, self.backup_online, "backup cloud")
        return result

    def start(self) -> None:
        threading.Thread(target=self._loop, name="sync", daemon=True).start()

    def stop(self) -> None:
        self._stop.set()

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.run_pass()
            except Exception:
                log.exception("sync pass failed")
            self._stop.wait(self.interval_s)


def _reason(e: Exception) -> str:
    import urllib.error
    if isinstance(e, urllib.error.HTTPError):
        return "the server refused the sync token" if e.code == 401 else f"server returned {e.code}"
    r = getattr(e, "reason", None)
    return str(r or e)[:200]
