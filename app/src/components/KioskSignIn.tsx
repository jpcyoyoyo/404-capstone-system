/**
 * Sign-in panel on the greenhouse display (14 Dec 2026): the same accounts as the phone app
 * (administrators and viewers). Opened by the Sign in chip on the wall display. The fields type
 * through the on-screen keyboard when the touch panel is used (CAP P11). Nothing typed is kept:
 * the panel clears on close, and the session it opens lives in memory only (AuthContext).
 */
import React, { useEffect, useRef, useState } from 'react';
import { IonIcon, IonSpinner } from '@ionic/react';
import { eyeOffOutline, eyeOutline, lockClosedOutline } from 'ionicons/icons';
import { useAuth } from '../contexts/AuthContext';

interface Props { base: string | null; demo: boolean; onClose: () => void }

const IDLE_CLOSE_MS = 2 * 60_000;

const KioskSignIn: React.FC<Props> = ({ base, demo, onClose }) => {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const last = useRef(Date.now());

  // Esc closes; an untouched panel closes after 2 minutes.
  useEffect(() => {
    const active = () => { last.current = Date.now(); };
    const key = (e: KeyboardEvent) => { active(); if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    window.addEventListener('pointerdown', active, true);
    window.addEventListener('input', active, true);
    const id = setInterval(() => { if (Date.now() - last.current > IDLE_CLOSE_MS) onClose(); }, 10_000);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('pointerdown', active, true); window.removeEventListener('input', active, true); clearInterval(id); };
  }, [onClose]);

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true); setErr(null);
    const r = await login(email.trim(), password, { base, demo });
    setBusy(false);
    if (r.ok) { setPassword(''); onClose(); }
    else { setErr(r.error); setPassword(''); }
  };

  const input: React.CSSProperties = { width: '100%', boxSizing: 'border-box', fontSize: 18, padding: '12px 14px', borderRadius: 10,
    border: '1px solid var(--sg-border)', background: 'var(--sg-bg)', color: 'var(--sg-text)', userSelect: 'text', WebkitUserSelect: 'text' };

  return (
    <div data-testid="kiosk-signin" role="dialog" aria-label="Sign in on the display"
      onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 150, background: 'rgba(2,6,23,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '4vh' }}>
      <form onSubmit={submit} className="sg-card" style={{ margin: 0, width: 'min(520px, 92vw)', padding: '18px 22px', cursor: 'default' }}>
        <div className="sg-row" style={{ gap: 10, marginBottom: 4 }}>
          <IonIcon icon={lockClosedOutline} style={{ fontSize: 24, color: 'var(--sg-green)' }} />
          <span style={{ fontSize: 20, fontWeight: 800 }}>Sign in on the display</span>
        </div>
        <div style={{ fontSize: 13.5, color: 'var(--sg-muted)', marginBottom: 12 }}>
          {demo ? 'Demo: any email and password open a simulated session.'
            : 'Same account as the phone app. Signs out by itself after 5 minutes untouched.'}
        </div>
        <input aria-label="Email" type="email" autoComplete="off" placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} style={{ ...input, marginBottom: 10 }} />
        <div style={{ position: 'relative' }}>
          <input aria-label="Password" type={show ? 'text' : 'password'} autoComplete="off" placeholder="Password" value={password}
            onChange={e => setPassword(e.target.value)} style={{ ...input, paddingRight: 56 }} />
          <button type="button" data-osk-keep aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(v => !v)}
            style={{ position: 'absolute', right: 6, top: 6, bottom: 6, width: 44, border: 0, borderRadius: 8, background: 'transparent', color: 'var(--sg-muted)', fontSize: 22 }}>
            <IonIcon icon={show ? eyeOffOutline : eyeOutline} />
          </button>
        </div>
        {err && <div role="alert" style={{ marginTop: 10, fontSize: 14.5, color: 'var(--sg-red)' }}>{err}</div>}
        <div className="sg-row" style={{ gap: 10, marginTop: 14, justifyContent: 'flex-end' }}>
          <button type="button" className="sg-kbtn sg-kbtn-quiet" onClick={onClose}>Cancel</button>
          <button type="submit" className="sg-kbtn" disabled={busy || !email.trim() || !password} data-testid="kiosk-signin-submit">
            {busy ? <IonSpinner name="dots" /> : 'Sign in'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default KioskSignIn;
