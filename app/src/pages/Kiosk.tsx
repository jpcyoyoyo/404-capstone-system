/**
 * Wall display for the greenhouse screen (browser kiosk on the Pi or any browser on the network).
 * Signed out it is read-only and needs no sign-in: the controller issues a display-only token to
 * requests from the Pi itself, or to anyone who knows GH_KIOSK_TOKEN (/kiosk?token=...).
 * /kiosk?demo=1 shows the simulation instead, for previews and as a defence fallback.
 *
 * Touch (CAP P11, 19 Nov 2026): when the screen's touch panel is plugged into the Pi, a tap on the
 * network chip opens the Network panel and a tap on one of its fields opens the on-screen keyboard.
 *
 * Sign-in on the display (14 Dec 2026): the Sign in chip opens components/KioskSignIn.tsx (the same
 * accounts as the phone app). Signed in, this screen stays the Home page, with KioskRail down the
 * left edge: a tile opens that reading, a device opens Controls, an alert opens it, and the rail opens
 * the phone app's pages with the same rules (viewers cannot control; locks disable buttons). The
 * sign-in is kept in memory only and ends after 5 minutes untouched (KioskSessionGuard).
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { IonPage, IonContent, IonIcon } from '@ionic/react';
import { useHistory, useLocation } from 'react-router-dom';
import { checkmarkCircle, leaf, wifiOutline, cloudDoneOutline, cloudOfflineOutline, personCircleOutline, chevronForward } from 'ionicons/icons';
import { ApiClient, normaliseBase } from '../api/client';
import type { AlertItem, MqttInfo, NetworkStatus } from '../contract/types';
import { useConnection } from '../contexts/ConnectionContext';
import { useAuth } from '../contexts/AuthContext';
import { LiveProvider } from '../providers/LiveProvider';
import { DemoProvider } from '../providers/DemoProvider';
import { useGreenhouse } from '../providers/GreenhouseProvider';
import { formatMetric, METRIC_INFO } from '../providers/metrics';
import type { MetricKey } from '../providers/types';
import { METRIC_ICON, ACTUATOR_ICON, statusColor } from '../components/display';
import { alertTitle, DEBUG_MODE_END, DEBUG_MODE_TEXT, LOCK_PAUSE, LOCK_SHORT, reasonText } from '../contract/codes';
import { debugModeLine, fmtTime, timeAgo, untilText } from '../components/format';
import { scheduleLine } from '../providers/stageSchedule';
import { FlashBox, LiveValue } from '../components/motion';
import KioskNetwork from '../components/KioskNetwork';
import DragScroll from '../components/DragScroll';
import OnScreenKeyboard from '../components/OnScreenKeyboard';
import KioskRail from '../components/KioskRail';
import KioskSignIn from '../components/KioskSignIn';
import { setKioskHome } from '../components/kioskIdle';

const TILES: MetricKey[] = ['temperature', 'humidity', 'soil_moisture', 'light', 'co2', 'ph', 'water_level', 'stock_weight'];
const DEVICES = ['irrigation', 'lights', 'doser', 'fan_exhaust'];
const SEV_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const SEV_COLOR: Record<string, string> = { critical: '#dc2626', high: '#ef4444', medium: '#f59e0b', low: '#3b82f6' };
const NET_MODE: Record<string, string> = { magso: 'MAgSO Wi-Fi', router: 'Router', hotspot: 'Hotspot', ethernet: 'Ethernet', none: 'No network', dev: 'Dev PC' };

/** Font size that scales with the screen: n px on the 1024-px display, larger on a TV. */
const fz = (n: number) => `clamp(${Math.round(n * 0.8)}px, ${(n / 10.24).toFixed(2)}vw, ${Math.round(n * 2)}px)`;

const DeviceTile: React.FC<{ id: string; onOpen?: () => void }> = ({ id, onOpen }) => {
  const gh = useGreenhouse();
  const def = gh.meta.actuators.find(a => a.id === id);
  const st = gh.actuators[id];
  if (!def) return null;
  const dosing = st?.lockout === 'DOSING';   // a dose in progress, not a fault
  const paused = def.installed && LOCK_PAUSE.has(st?.lockout ?? '');   // e.g. off while the pressure washer runs
  const locked = def.installed && !!st?.lockout && st.lockout !== 'NOT_INSTALLED' && !dosing && !paused;
  const on = (!!st?.on || dosing) && def.installed;
  const color = !def.installed ? '#64748b' : locked ? '#ef4444' : paused ? '#f59e0b' : on ? '#22c55e' : '#94a3b8';
  const badge = !def.installed ? 'N/A' : locked ? 'LOCKED' : paused ? 'PAUSED' : dosing ? 'DOSING' : on ? 'ON' : 'OFF';
  const detail = !def.installed ? 'Not installed'
    : dosing ? 'Dosing fertilizer'
    : locked || paused ? (LOCK_SHORT[st?.lockout ?? ''] ?? reasonText(st?.lockout))
    : st?.mode === 'MANUAL' ? `Manual · ${st.manual_until ? untilText(st.manual_until) : 'held'}`
    : `Automatic${st?.since ? ` · since ${fmtTime(st.since)}` : ''}`;
  const circuit = id === 'irrigation' ? (on ? st?.circuit : st?.stage_circuit) : null;
  return (
    <div data-testid={`kiosk-device-${id}`} onClick={onOpen} role={onOpen ? 'button' : undefined}
      style={{ display: 'flex', alignItems: 'center', gap: '0.9vw', padding: '0.9vh 0.8vw', borderRadius: 10, cursor: onOpen ? 'pointer' : undefined,
      background: on ? 'rgba(34,197,94,0.10)' : 'var(--sg-elevated)', border: `1px solid ${on ? 'rgba(34,197,94,0.45)' : locked ? 'rgba(239,68,68,0.45)' : 'var(--sg-border)'}`,
      opacity: def.installed ? 1 : 0.55, minWidth: 0 }}>
      <div style={{ width: fz(38), height: fz(38), borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: `${color}26`, color, fontSize: fz(20) }}>
        <IonIcon icon={ACTUATOR_ICON[id]} />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="sg-row-between" style={{ gap: 6 }}>
          <span style={{ fontSize: fz(15), fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{def.name}</span>
          <span style={{ fontSize: fz(12), fontWeight: 800, letterSpacing: 0.5, padding: '1px 8px', borderRadius: 999, flexShrink: 0,
            background: on ? '#22c55e' : 'transparent', color: on ? '#04210f' : color, border: `1.5px solid ${color}` }}>{badge}</span>
        </div>
        <div style={{ fontSize: fz(11.5), color: st?.mode === 'MANUAL' || paused ? '#f59e0b' : locked ? '#ef4444' : 'var(--sg-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {detail}{circuit ? ` · ${circuit} circuit` : ''}
        </div>
      </div>
    </div>
  );
};

const AlertRow: React.FC<{ a: AlertItem; onOpen?: () => void }> = ({ a, onOpen }) => {
  const c = SEV_COLOR[a.severity] ?? '#94a3b8';
  return (
    <div className="sg-alert-in" onClick={onOpen} role={onOpen ? 'button' : undefined}
      style={{ display: 'flex', gap: '0.8vw', alignItems: 'stretch', padding: '0.6vh 0', borderBottom: '1px solid var(--sg-border)', minWidth: 0, cursor: onOpen ? 'pointer' : undefined }}>
      <div style={{ width: 4, borderRadius: 2, background: c, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="sg-row-between" style={{ gap: 8 }}>
          <span style={{ fontSize: fz(14), fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
            <span className={a.severity === 'critical' || a.severity === 'high' ? 'sg-urgent' : undefined}
              style={{ display: 'inline-block', fontSize: fz(10), fontWeight: 800, color: c, border: `1px solid ${c}`, borderRadius: 4, padding: '0 5px', marginRight: 6, verticalAlign: 'middle' }}>
              {a.severity.toUpperCase()}
            </span>
            {alertTitle(a.code)}
          </span>
          <span style={{ fontSize: fz(11), color: 'var(--sg-dim)', flexShrink: 0 }}>{timeAgo(a.raised_at)}{a.acknowledged_at ? ' · seen' : ''}</span>
        </div>
        <div style={{ fontSize: fz(11.5), color: 'var(--sg-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.message}</div>
      </div>
    </div>
  );
};

interface ViewProps {
  base: string | null;
  kioskApi: ApiClient | null;
  /** Signed in on the display: tiles, devices and alerts open their pages. */
  interactive?: boolean;
  /** Signed out: the Sign in chip. */
  onSignIn?: () => void;
}

const KioskView: React.FC<ViewProps> = ({ base, kioskApi, interactive = false, onSignIn }) => {
  const gh = useGreenhouse();
  const history = useHistory();
  const auth = useAuth();
  const open = (path: string) => (interactive ? () => history.push(path) : undefined);
  const [now, setNow] = useState(new Date());
  const [panel, setPanel] = useState(false);
  const [cursor, setCursor] = useState(false);
  const [net, setNet] = useState<NetworkStatus | null>(null);
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(id); }, []);

  // A mouse may be plugged in for the Network panel: show the pointer while it moves, hide it when idle.
  // A finger on the touch panel never shows it (a tap also fires mouse events, so go by pointerType).
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const move = (e: PointerEvent) => {
      if (e.pointerType && e.pointerType !== 'mouse') { setCursor(false); return; }
      setCursor(true); clearTimeout(t); t = setTimeout(() => setCursor(false), 4000);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerdown', move);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerdown', move); clearTimeout(t); };
  }, []);
  // N opens the Network panel (keyboard plugged into the controller).
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (!panel && (e.key === 'n' || e.key === 'N') && tag !== 'INPUT' && tag !== 'TEXTAREA') { e.preventDefault(); setPanel(true); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [panel]);
  useEffect(() => {
    if (!kioskApi) return;
    const load = () => kioskApi.network().then(setNet).catch(() => setNet(null));
    load();
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
  }, [kioskApi, panel]);
  const closePanel = useCallback(() => setPanel(false), []);

  const stage = gh.meta.stages.find(s => s.id === gh.activeStageId);
  const sched = gh.stageSchedule;
  const stale = gh.lastUpdate ? Date.now() - Date.parse(gh.lastUpdate) > 120_000 : true;
  const status = gh.mode === 'demo' ? { t: 'DEMO — SIMULATED DATA', c: '#f59e0b' }
    : !gh.ready ? { t: 'CONNECTING…', c: '#94a3b8' }
    : gh.debugMode ? { t: 'DEBUG MODE — CONTROL STOPPED', c: '#f59e0b' }
    : !gh.controllerOnline || stale ? { t: 'CONTROLLER NOT REPORTING', c: '#ef4444' }
    : { t: gh.streaming ? 'LIVE' : 'UPDATING', c: '#22c55e' };

  const alerts = [...gh.openAlerts].sort((x, y) => (SEV_RANK[x.severity] ?? 9) - (SEV_RANK[y.severity] ?? 9) || Date.parse(y.raised_at) - Date.parse(x.raised_at));
  const sevCount = alerts.reduce<Record<string, number>>((m, a) => ({ ...m, [a.severity]: (m[a.severity] ?? 0) + 1 }), {});
  const SHOW = 3;
  const onCount = DEVICES.filter(id => gh.actuators[id]?.on).length;
  const manualCount = DEVICES.filter(id => gh.actuators[id]?.mode === 'MANUAL').length;
  const cloudOk = net?.cloud.health === 'ok';

  return (
    // On touch: no long-press menu, no text selection on a held finger, no double-tap zoom.
    <div className="sg-kiosk" onContextMenu={e => e.preventDefault()}
      style={{ minHeight: '100vh', background: 'var(--sg-bg)', color: 'var(--sg-text)', padding: '2vh 2.5vw', display: 'flex', flexDirection: 'column', gap: '1.8vh',
      cursor: cursor || panel ? 'default' : 'none', userSelect: 'none', WebkitUserSelect: 'none', touchAction: 'manipulation' }}>
      <div className="sg-row-between">
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 'clamp(20px, 3vw, 44px)', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '0.5vw' }}>
            <IonIcon icon={leaf} style={{ color: 'var(--sg-green)', flexShrink: 0 }} />{gh.meta.name}
          </div>
          <div style={{ fontSize: 'clamp(12px, 1.4vw, 22px)', color: 'var(--sg-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {gh.activePreset ? `${gh.activePreset.name} · ` : ''}<b style={{ color: 'var(--sg-text)' }}>{stage?.name} stage</b>
            {sched ? ` · ${scheduleLine(sched, id => gh.meta.stages.find(s => s.id === id)?.name ?? id)}` : ''} · {stage?.irrigation_mode} irrigation · updated {timeAgo(gh.lastUpdate)}
          </div>
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 'clamp(24px, 4vw, 60px)', fontWeight: 800, fontVariantNumeric: 'tabular-nums', lineHeight: 1 }}>
            {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </div>
          <div style={{ fontSize: 'clamp(12px, 1.3vw, 20px)', fontWeight: 700, color: status.c }}><span className={`sg-live-dot${status.t === 'LIVE' ? ' on' : ''}`} style={{ width: '0.5em', height: '0.5em' }} /> {status.t}</div>
          <div role="button" tabIndex={0} title="Network and cloud (tap, or press N)" data-testid="kiosk-net-chip" onClick={() => setPanel(true)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 4, padding: '6px 12px', minHeight: 36, borderRadius: 999, cursor: 'pointer',
              border: '1px solid var(--sg-border)', background: 'var(--sg-elevated)', fontSize: fz(12), color: 'var(--sg-muted)' }}>
            <IonIcon icon={wifiOutline} /> {gh.mode === 'demo' ? 'Demo' : net ? (net.wifi?.ssid ?? NET_MODE[net.mode] ?? net.mode) : (NET_MODE[gh.meta.network_mode ?? ''] ?? 'Network')}
            {net && <><span style={{ opacity: 0.4 }}>|</span><IonIcon icon={cloudOk ? cloudDoneOutline : cloudOfflineOutline} style={{ color: cloudOk ? '#22c55e' : '#f59e0b' }} /> {cloudOk ? 'Cloud' : 'Cloud!'}</>}
            <span style={{ opacity: 0.6, fontSize: '0.85em', border: '1px solid var(--sg-border)', borderRadius: 3, padding: '0 4px' }}>N</span>
          </div>
          {!interactive && onSignIn && (
            <div role="button" tabIndex={0} className="sg-kchip" data-testid="kiosk-signin-chip" onClick={onSignIn}
              style={{ marginTop: 4, marginLeft: 8, fontSize: fz(13) }}>
              <IonIcon icon={personCircleOutline} style={{ fontSize: '1.3em' }} /> Sign in
            </div>
          )}
        </div>
      </div>

      {gh.debugMode && (
        <div className="sg-banner-warn" data-testid="kiosk-debug-banner"
          style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '1vw', padding: '1vh 1.2vw', fontSize: fz(15), lineHeight: 1.35 }}>
          <span className="sg-pill sg-pill-warn" style={{ fontSize: fz(13), flexShrink: 0 }}>DEBUG MODE</span>
          <span><b>{debugModeLine(gh.debugMode) || 'On'}.</b> {DEBUG_MODE_TEXT} {DEBUG_MODE_END}</span>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '1.5vw', flex: 1 }}>
        {TILES.map(k => {
          const m = gh.metrics[k];
          const c = statusColor(m.status);
          const shown = k === 'stock_weight' && m.value !== null ? (m.value / 1000).toFixed(2) : formatMetric(k, m.value);
          return (
            <FlashBox key={k} watch={shown} color={c} className="sg-card" onClick={open(`/tabs/live-monitor/metric/${k}`)}
              style={{ margin: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', borderTop: `4px solid ${c}`, opacity: m.installed ? 1 : 0.4, transition: 'border-color 0.4s', cursor: interactive ? 'pointer' : undefined }}>
              <div className="sg-row sg-gap-8" style={{ fontSize: 'clamp(12px, 1.4vw, 22px)', color: 'var(--sg-muted)' }}>
                <IonIcon icon={METRIC_ICON[k]} style={{ color: c, fontSize: 'clamp(26px, 3vw, 52px)', flexShrink: 0 }} /> {METRIC_INFO[k].label}
              </div>
              <div style={{ fontSize: 'clamp(28px, 5vw, 84px)', fontWeight: 800, lineHeight: 1.05, fontVariantNumeric: 'tabular-nums' }}>
                <LiveValue value={shown} />
                <span style={{ fontSize: '0.35em', fontWeight: 500, color: 'var(--sg-muted)', marginLeft: 6 }}>{m.value !== null ? (k === 'stock_weight' ? 'kg' : m.unit) : ''}</span>
              </div>
              <div style={{ fontSize: 'clamp(11px, 1.2vw, 18px)', color: m.note ? c : 'var(--sg-dim)' }}>
                {m.note ?? (m.band ? `target ${m.band.min}–${m.band.max}` : '')}
              </div>
            </FlashBox>
          );
        })}
      </div>

      {/* minmax(0, …): long one-line alert messages must shorten with "…", not widen their column
          and squeeze Devices (seen on the Pi, 10 Oct) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)', gap: '1.5vw' }}>
        <div className="sg-card" style={{ margin: 0, minWidth: 0 }} data-testid="kiosk-devices">
          <div className="sg-row-between" style={{ marginBottom: '1vh' }}>
            <span style={{ fontSize: fz(14), fontWeight: 700, color: 'var(--sg-muted)', letterSpacing: 0.5, textTransform: 'uppercase' }}>Devices</span>
            <span style={{ fontSize: fz(12), color: 'var(--sg-muted)' }}>
              <b style={{ color: onCount ? '#22c55e' : 'var(--sg-muted)' }}>{onCount} on</b>{manualCount ? <> · <b style={{ color: '#f59e0b' }}>{manualCount} manual</b></> : ''}
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.8vw' }}>
            {DEVICES.map(id => <DeviceTile key={id} id={id} onOpen={open('/tabs/controls')} />)}
          </div>
          <div className="sg-row" style={{ gap: '0.6vw', marginTop: '1vh', flexWrap: 'wrap' }}>
            {[{ id: 'controller', label: 'Controller', ok: gh.controllerOnline && !stale }, ...gh.meta.nodes.map(n => ({ id: n.id, label: n.id.replace('node_', 'Node ').toUpperCase().replace('NODE ', 'Node '), ok: !!gh.nodes[n.id] }))].map(n => (
              <span key={n.id} style={{ fontSize: fz(11.5), padding: '2px 9px', borderRadius: 999, border: `1px solid ${n.ok ? 'rgba(34,197,94,0.4)' : 'rgba(239,68,68,0.5)'}`,
                color: n.ok ? 'var(--sg-text)' : '#ef4444', background: n.ok ? 'transparent' : 'rgba(239,68,68,0.08)' }}>
                <span style={{ color: n.ok ? '#22c55e' : '#ef4444' }}>●</span> {n.label} {n.ok ? 'online' : 'OFFLINE'}
              </span>
            ))}
          </div>
        </div>

        <div className="sg-card" style={{ margin: 0, minWidth: 0, display: 'flex', flexDirection: 'column' }} data-testid="kiosk-alerts">
          <div className="sg-row-between" style={{ marginBottom: '0.6vh', gap: 8 }}>
            <span style={{ fontSize: fz(14), fontWeight: 700, color: 'var(--sg-muted)', letterSpacing: 0.5, textTransform: 'uppercase', whiteSpace: 'nowrap', flexShrink: 0 }}>
              Open alerts {alerts.length > 0 && <span style={{ marginLeft: 6, padding: '0 8px', borderRadius: 999, background: SEV_COLOR[alerts[0].severity], color: '#fff', fontSize: fz(12) }}>{alerts.length}</span>}
            </span>
            <span className="sg-row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end', minWidth: 0 }}>
              {(['critical', 'high', 'medium', 'low'] as const).filter(sv => sevCount[sv]).map(sv => (
                <span key={sv} style={{ fontSize: fz(11), color: SEV_COLOR[sv], border: `1px solid ${SEV_COLOR[sv]}`, borderRadius: 999, padding: '0 7px', whiteSpace: 'nowrap' }}>{sevCount[sv]} {sv}</span>
              ))}
            </span>
          </div>
          {alerts.length === 0 ? (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '1vw', minHeight: '9vh' }}>
              <IonIcon className="sg-pop" icon={checkmarkCircle} style={{ color: '#22c55e', fontSize: fz(40) }} />
              <div>
                <div style={{ fontSize: fz(18), fontWeight: 800, color: '#22c55e' }}>All clear</div>
                <div style={{ fontSize: fz(12), color: 'var(--sg-muted)' }}>No open alerts</div>
              </div>
            </div>
          ) : (
            <>
              {alerts.slice(0, SHOW).map(a => <AlertRow key={a.id} a={a} onOpen={open(`/tabs/alert-detail/${a.id}`)} />)}
              {alerts.length > SHOW && (interactive
                ? <div role="button" onClick={open('/tabs/alerts')} style={{ fontSize: fz(12), color: 'var(--sg-blue)', marginTop: '0.6vh', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                    + {alerts.length - SHOW} more — see all alerts <IonIcon icon={chevronForward} /></div>
                : <div style={{ fontSize: fz(11.5), color: 'var(--sg-muted)', marginTop: '0.6vh' }}>+ {alerts.length - SHOW} more — sign in or open Alerts in the app</div>
              )}
            </>
          )}
        </div>
      </div>
      {panel && <KioskNetwork base={base} kioskApi={kioskApi} onClose={closePanel}
        admin={interactive && auth.isAdmin && auth.api ? { api: auth.api, name: auth.session?.user.name ?? '' } : null} />}
      {/* Signed in, KioskSessionGuard mounts the keyboard for every page. */}
      {!interactive && <OnScreenKeyboard />}
      {!interactive && <DragScroll />}
    </div>
  );
};

const Kiosk: React.FC = () => {
  const loc = useLocation();
  const conn = useConnection();
  const q = useMemo(() => new URLSearchParams(loc.search), [loc.search]);
  const demo = q.get('demo') === '1';
  // (Ionic keeps this page mounted under the others, where the location is theirs.)
  useEffect(() => { if (loc.pathname === '/kiosk') setKioskHome(loc.search); }, [loc.pathname, loc.search]);
  const base = useMemo(() => {
    if (q.get('api')) return normaliseBase(q.get('api')!);
    if (window.location.port === '8000') return window.location.origin;
    return conn.activeBase ?? normaliseBase(`${window.location.hostname}:8000`);
  }, [q, conn.activeBase]);
  const [auth, setAuth] = useState<{ token: string; mqtt: MqttInfo | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const user = useAuth();
  const signedIn = user.isKiosk && user.isAuthenticated;
  const [signIn, setSignIn] = useState(false);
  const openSignIn = useCallback(() => setSignIn(true), []);
  const closeSignIn = useCallback(() => setSignIn(false), []);

  useEffect(() => {
    if (demo) return;
    let alive = true;
    const get = () => new ApiClient(base, { access: () => null, refresh: async () => null }).kioskToken(q.get('token') ?? undefined)
      .then(t => { if (alive) { setAuth({ token: t.access_token, mqtt: t.mqtt }); setErr(null); } })
      .catch(e => { if (alive) setErr(e instanceof Error ? e.message : 'Cannot reach the controller.'); });
    get();
    const retry = setInterval(() => { if (!alive) return; get(); }, 6 * 3600_000);
    return () => { alive = false; clearInterval(retry); };
  }, [base, demo, q]);

  // Retry quickly while there is no token yet (controller still booting).
  useEffect(() => {
    if (demo || auth) return;
    const again = setInterval(() => {
      new ApiClient(base, { access: () => null, refresh: async () => null }).kioskToken(q.get('token') ?? undefined)
        .then(t => setAuth({ token: t.access_token, mqtt: t.mqtt })).catch(() => { /* keep waiting */ });
    }, 10_000);
    return () => clearInterval(again);
  }, [auth, base, demo, q]);

  const api = useMemo(() => auth ? new ApiClient(base, {
    access: () => auth.token,
    refresh: async () => {
      try { const t = await new ApiClient(base, { access: () => null, refresh: async () => null }).kioskToken(q.get('token') ?? undefined); setAuth({ token: t.access_token, mqtt: t.mqtt }); return t.access_token; }
      catch { return null; }
    },
  }) : null, [auth, base, q]);

  return (
    <IonPage>
      <IonContent>
        {signedIn ? (
          // Signed in: the app-wide provider for this sign-in (live or demo), the rail on the left.
          <div className="sg-kiosk-signed">
            <KioskRail />
            <div className="sg-kiosk-main"><KioskView base={demo ? null : base} kioskApi={user.api} interactive /></div>
          </div>
        )
          : demo ? <DemoProvider><KioskView base={null} kioskApi={null} onSignIn={openSignIn} /></DemoProvider>
          : api ? <LiveProvider override={{ api, mqtt: auth?.mqtt ?? null }}><KioskView base={base} kioskApi={api} onSignIn={openSignIn} /></LiveProvider>
          : (
            <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, background: 'var(--sg-bg)' }}>
              <div style={{ fontSize: 28, fontWeight: 800, color: 'var(--sg-text)' }}>🌿 Smart Greenhouse</div>
              <div style={{ fontSize: 16, color: 'var(--sg-muted)' }}>{err ? `Waiting for the controller at ${base} — ${err}` : 'Connecting…'}</div>
            </div>
          )}
        {signIn && !signedIn && <KioskSignIn base={demo ? null : base} demo={demo} onClose={closeSignIn} />}
      </IonContent>
    </IonPage>
  );
};

export default Kiosk;
