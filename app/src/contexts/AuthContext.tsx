/**
 * Sign-in. In live mode the controller checks the password and issues tokens
 * (access + refresh); in demo mode any non-empty credentials open a clearly
 * labelled demo session that never reaches hardware.
 *
 * Greenhouse display (/kiosk, 14 Dec 2026): a sign-in on the display is a *kiosk session*. It is
 * kept in this page's memory only (a refresh, a reboot or the 5-minute idle sign-out ends it,
 * components/KioskSessionGuard.tsx), it talks to the controller the display uses (its own address
 * and demo/live mode, not the saved Connection settings), and its tokens say "via display" so the
 * Activity log can tell the display from a phone.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, ReactNode } from 'react';
import { ApiClient, signInError, signInRefused } from '../api/client';
import type { MqttInfo, SessionUser, TokenResponse } from '../contract/types';
import { useConnection, type DataMode } from './ConnectionContext';
import { disablePush } from '../components/push';
import { kioskHome } from '../components/kioskIdle';

export type { SessionUser };

export interface Session {
  mode: 'live' | 'demo';
  token: string;
  refreshToken: string | null;
  user: SessionUser;
  issuedAt: string;
  base: string | null;
  mqtt: MqttInfo | null;
  /** Signed in on the greenhouse display: memory only, its own address and mode. */
  kiosk?: boolean;
}

/** Sign-in on the greenhouse display instead of the phone app. */
export interface KioskLogin { base: string | null; demo: boolean }

export type LoginResult = { ok: true } | { ok: false; error: string };

interface AuthApi {
  session: Session | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  /** Signed in on the greenhouse display (memory-only kiosk session). */
  isKiosk: boolean;
  /** Where a page that needs a sign-in sends you without one: the wall display after a display
   *  sign-in ended (idle, signed out, refused), else the sign-in screen. */
  signedOutTo: string;
  /** Live or demo for the data provider: the kiosk session's own mode, else Connection settings. */
  mode: DataMode;
  /** REST client for the active controller path; null in demo mode or while offline. */
  api: ApiClient | null;
  login: (email: string, password: string, kiosk?: KioskLogin) => Promise<LoginResult>;
  /** Signs this device out; the account's other devices stay signed in. */
  logout: () => void;
  /** Signs this account out on every device (needs the server to answer). */
  logoutEverywhere: () => Promise<LoginResult>;
  changePassword: (current: string, next: string) => Promise<LoginResult>;
}

const STORAGE_KEY = 'sg-session';

function loadInitial(): Session | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && s.mode && s.user && !s.kiosk) return s;
    }
  } catch { /* ignore corrupt storage */ }
  return null;
}

function newToken(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `sess-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function fromTokens(t: TokenResponse, base: string, kiosk = false): Session {
  const u = t.user!;
  return {
    mode: 'live', token: t.access_token, refreshToken: t.refresh_token ?? null,
    user: { id: String(u.id), email: u.email, name: u.name, role: u.role },
    issuedAt: new Date().toISOString(), base, mqtt: t.mqtt, ...(kiosk ? { kiosk: true } : {}),
  };
}


const Ctx = createContext<AuthApi>({
  session: null, isAuthenticated: false, isAdmin: false, isKiosk: false, signedOutTo: '/login', mode: 'live', api: null,
  login: async () => ({ ok: false, error: 'Auth not ready' }), logout: () => {},
  logoutEverywhere: async () => ({ ok: false, error: 'Auth not ready' }),
  changePassword: async () => ({ ok: false, error: 'Auth not ready' }),
});

export const useAuth = () => useContext(Ctx);

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const conn = useConnection();
  const [session, setSession] = useState<Session | null>(loadInitial);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const lastWasKiosk = useRef(false);
  if (session) lastWasKiosk.current = !!session.kiosk;

  // A kiosk session is never written to the browser's storage (and removes a stored phone session,
  // so one browser holds one sign-in).
  useEffect(() => {
    try {
      if (session && !session.kiosk) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      else localStorage.removeItem(STORAGE_KEY);
    } catch { /* storage unavailable */ }
  }, [session]);

  // Switching between demo and live invalidates the other mode's session (the display's own
  // session keeps the mode it was signed in with).
  useEffect(() => {
    if (session && !session.kiosk && session.mode !== conn.mode) setSession(null);
  }, [conn.mode, session]);

  const kiosk = !!session?.kiosk;
  const mode: DataMode = kiosk ? session!.mode : conn.mode;
  const kioskBase = kiosk ? session!.base : null;
  const refreshing = useRef<Promise<string | null> | null>(null);

  const api = useMemo(() => {
    const base = kiosk ? kioskBase : conn.activeBase;
    if (mode === 'demo' || !base) return null;
    return new ApiClient(base, {
      access: () => sessionRef.current?.token ?? null,
      refresh: async () => {
        const s = sessionRef.current;
        if (!s?.refreshToken) return null;
        if (!refreshing.current) {
          refreshing.current = (async () => {
            try {
              const t = await new ApiClient(base, { access: () => null, refresh: async () => null }).refreshToken(s.refreshToken!);
              const next = fromTokens(t, base, !!sessionRef.current?.kiosk);
              setSession(next);
              sessionRef.current = next;
              return next.token;
            } catch (e) {
              // Only a refusal from the server ends the sign-in; with no connection the request
              // fails with that error and the next one tries again (api/client.ts, signInRefused).
              if (!signInRefused(e)) throw e;
              setSession(null);
              return null;
            } finally {
              refreshing.current = null;
            }
          })();
        }
        return refreshing.current;
      },
    });
  }, [mode, kiosk, kioskBase, conn.activeBase]);

  const login = useCallback(async (email: string, password: string, k?: KioskLogin): Promise<LoginResult> => {
    if (!email.trim() || !password.trim()) return { ok: false, error: 'Enter both an email and a password.' };
    if (k) {
      if (k.demo) {
        await new Promise(r => setTimeout(r, 300));
        setSession({
          mode: 'demo', token: newToken(), refreshToken: null, issuedAt: new Date().toISOString(), base: null, mqtt: null, kiosk: true,
          user: { id: 'demo-admin', name: email.split('@')[0] || 'Demo Administrator', email: email.trim(), role: 'admin' },
        });
        return { ok: true };
      }
      if (!k.base) return { ok: false, error: 'The display cannot reach the controller yet. Wait for the readings to appear, then try again.' };
      try {
        const t = await new ApiClient(k.base, { access: () => null, refresh: async () => null }).login(email, password, 'display');
        setSession(fromTokens(t, k.base, true));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: signInError(e) };
      }
    }
    if (conn.mode === 'demo') {
      await new Promise(r => setTimeout(r, 300));
      setSession({
        mode: 'demo', token: newToken(), refreshToken: null, issuedAt: new Date().toISOString(), base: null, mqtt: null,
        user: { id: 'demo-admin', name: email.split('@')[0] || 'Demo Administrator', email: email.trim(), role: 'admin' },
      });
      return { ok: true };
    }
    let base = conn.activeBase;
    if (!base) base = (await conn.resolve()).base;
    if (!base) {
      return { ok: false, error: 'Cannot reach the controller. Check you are on the greenhouse Wi-Fi and the address in Connection settings, or use Demo mode.' };
    }
    try {
      const t = await new ApiClient(base, { access: () => null, refresh: async () => null }).login(email, password);
      setSession(fromTokens(t, base));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: signInError(e) };
    }
  }, [conn]);

  const logout = useCallback(() => {
    const s = sessionRef.current;
    if (s?.mode === 'live' && api) {
      // This device stops getting notifications first (components/push.ts), with the token still valid.
      const token = s.token;
      const c = new ApiClient(api.base, { access: () => token, refresh: async () => null });
      disablePush(c).finally(() => c.logout().catch(() => { /* offline: the token simply expires */ }));
    }
    setSession(null);
  }, [api]);

  const logoutEverywhere = useCallback(async (): Promise<LoginResult> => {
    const s = sessionRef.current;
    if (s?.mode !== 'live') { setSession(null); return { ok: true }; }
    if (!api) return { ok: false, error: 'Not connected to the controller, so the other devices cannot be signed out. Try again when connected.' };
    const token = s.token;
    const c = new ApiClient(api.base, { access: () => token, refresh: async () => null });
    try {
      await disablePush(c).catch(() => { /* this device's notifications: best effort */ });
      await c.logout(true);
    } catch (e) {
      return { ok: false, error: `${e instanceof Error ? e.message : 'Sign-out failed.'} Your devices are still signed in.` };
    }
    setSession(null);
    return { ok: true };
  }, [api]);

  const changePassword = useCallback(async (current: string, next: string): Promise<LoginResult> => {
    if (next.length < 8) return { ok: false, error: 'Use at least 8 characters.' };
    const s = sessionRef.current;
    if (!s) return { ok: false, error: 'Not signed in.' };
    if (s.mode === 'demo') { await new Promise(r => setTimeout(r, 300)); return { ok: true }; }
    if (!api) return { ok: false, error: 'Not connected to the controller.' };
    try {
      const t = await api.changePassword(current, next);
      setSession(fromTokens(t, api.base, !!s.kiosk));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : 'Could not change the password.' };
    }
  }, [api]);

  const value: AuthApi = {
    session, isAuthenticated: !!session && (kiosk || session.mode === conn.mode),
    isAdmin: session?.user.role === 'admin', isKiosk: kiosk, signedOutTo: lastWasKiosk.current ? kioskHome() : '/login',
    mode, api, login, logout, logoutEverywhere, changePassword,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};
