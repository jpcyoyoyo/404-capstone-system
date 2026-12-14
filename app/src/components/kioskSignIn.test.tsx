/** Sign-in and controls on the greenhouse display (14 Dec 2026). */
import React, { useState } from 'react';
import { render, screen } from '@testing-library/react';
import { act } from 'react';
import OnScreenKeyboard from './OnScreenKeyboard';
import { numberText, numberValue } from './oskNumber';
import { KIOSK_IDLE_MS, kioskIdleLeft, mmss, touchKiosk } from './kioskIdle';
import { ConnectionProvider } from '../contexts/ConnectionContext';
import { AuthProvider, useAuth } from '../contexts/AuthContext';
import { signInError, ApiError } from '../api/client';

const pointer = (type: string, target: Element, pointerType: string) => {
  const e = new Event(type, { bubbles: true, cancelable: true }) as Event & { pointerType: string };
  Object.defineProperty(e, 'pointerType', { value: pointerType });
  act(() => { target.dispatchEvent(e); });
};
const tapKey = (label: string) => pointer('pointerdown', screen.getByRole('button', { name: label }), 'touch');

describe('number pad', () => {
  it('keeps what was typed and gives the field only a number', () => {
    let d = '';
    for (const k of ['1', '2', '.', '5']) d = numberText(d, k);
    expect(d).toBe('12.5');
    expect(numberValue('12.')).toBe('12');
    expect(numberValue('-')).toBe('');
    expect(numberText('0', '7')).toBe('7');
    expect(numberText('', '.')).toBe('0.');
    expect(numberText('3.1', '.')).toBe('3.1');
    expect(numberText('4', '-')).toBe('-4');
    expect(numberText('-4', '-')).toBe('4');
    expect(numberText('4.5', 'backspace')).toBe('4.');
  });

  it('shows digits for a number field and types a decimal into it', () => {
    const Field: React.FC = () => {
      const [v, setV] = useState('');
      return <div><input aria-label="Grams" type="number" inputMode="decimal" value={v} onChange={e => setV(e.target.value)} />
        <span data-testid="v">{v}</span><OnScreenKeyboard /></div>;
    };
    render(<Field />);
    pointer('pointerdown', screen.getByLabelText('Grams'), 'touch');
    expect(screen.queryByRole('button', { name: 'q' })).toBeNull();
    tapKey('2'); tapKey('Point'); tapKey('5');
    expect(screen.getByTestId('v')).toHaveTextContent('2.5');
    tapKey('Backspace'); tapKey('Backspace');
    expect(screen.getByTestId('v')).toHaveTextContent('2');
  });

  it('submits the form a field is in on Enter', () => {
    let sent = 0;
    const F: React.FC = () => {
      const [v, setV] = useState('');
      return <form onSubmit={e => { e.preventDefault(); sent++; }}>
        <input aria-label="Email" value={v} onChange={e => setV(e.target.value)} /><OnScreenKeyboard /></form>;
    };
    render(<F />);
    pointer('pointerdown', screen.getByLabelText('Email'), 'touch');
    tapKey('Enter');
    expect(sent).toBe(1);
  });
});

describe('idle clock', () => {
  it('counts down 5 minutes from the last input', () => {
    touchKiosk(1_000_000);
    expect(kioskIdleLeft(1_000_000)).toBe(KIOSK_IDLE_MS);
    expect(kioskIdleLeft(1_000_000 + KIOSK_IDLE_MS - 25_000)).toBe(25_000);
    expect(kioskIdleLeft(1_000_000 + KIOSK_IDLE_MS + 1)).toBe(0);
    expect(mmss(245_000)).toBe('4:05');
  });
});

describe('sign-in wording', () => {
  it('names a wrong password and passes the pause message through', () => {
    expect(signInError(new ApiError(401, 'wrong email or password'))).toBe('Wrong email or password.');
    expect(signInError(new ApiError(429, 'Too many wrong passwords. Sign-in is paused for 5 minutes'))).toMatch(/paused for 5 minutes/);
  });
});

describe('display session', () => {
  let auth: ReturnType<typeof useAuth> | null = null;
  const Probe: React.FC = () => { auth = useAuth(); return null; };
  beforeEach(() => { localStorage.clear(); auth = null; });

  it('lives in memory only, keeps its own mode, and sends a later page back to the display', async () => {
    render(<ConnectionProvider><AuthProvider><Probe /></AuthProvider></ConnectionProvider>);
    expect(auth!.mode).toBe('live');
    await act(async () => { await auth!.login('juan@greenhouse.ph', 'x', { base: null, demo: true }); });
    expect(auth!.isAuthenticated).toBe(true);
    expect(auth!.isKiosk).toBe(true);
    expect(auth!.mode).toBe('demo');                    // the saved Connection setting stays live
    expect(localStorage.getItem('sg-session')).toBeNull();
    act(() => { auth!.logout(); });
    expect(auth!.isAuthenticated).toBe(false);
    expect(auth!.signedOutTo).toBe('/kiosk');
  });

  it('a phone sign-in is still saved and goes back to /login', async () => {
    localStorage.setItem('sg-connection', JSON.stringify({ mode: 'demo', controllers: [], cloudUrl: '' }));
    render(<ConnectionProvider><AuthProvider><Probe /></AuthProvider></ConnectionProvider>);
    await act(async () => { await auth!.login('a@b.ph', 'x'); });
    expect(auth!.isKiosk).toBe(false);
    expect(localStorage.getItem('sg-session')).not.toBeNull();
    act(() => { auth!.logout(); });
    expect(auth!.signedOutTo).toBe('/login');
  });

  it('a live display sign-in without a controller address says to wait', async () => {
    render(<ConnectionProvider><AuthProvider><Probe /></AuthProvider></ConnectionProvider>);
    let r: { ok: boolean; error?: string } = { ok: true };
    await act(async () => { r = await auth!.login('a@b.ph', 'x', { base: null, demo: false }); });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/cannot reach the controller/);
  });
});
