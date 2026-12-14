/**
 * Looks after a sign-in on the greenhouse display (14 Dec 2026), on every page while it lasts:
 * - counts any touch, key, mouse or typed input as activity (components/kioskIdle.ts);
 * - 30 s before the 5-minute idle limit, covers the screen with a warning (a tap anywhere stays);
 * - at the limit, or on "Sign out now", returns to the wall display and signs out;
 * - mounts the on-screen keyboard for every page (the display's touch panel, CAP P11);
 * - mounts drag-to-scroll (components/DragScroll.tsx): the panel can reach the browser as a mouse.
 * Renders nothing for a phone or desktop sign-in.
 */
import React, { useEffect, useState } from 'react';
import { IonIcon } from '@ionic/react';
import { timeOutline } from 'ionicons/icons';
import { useAuth } from '../contexts/AuthContext';
import { KIOSK_WARN_MS, kioskIdleLeft, touchKiosk } from './kioskIdle';
import DragScroll from './DragScroll';
import OnScreenKeyboard from './OnScreenKeyboard';
import { useKioskSignOut } from './useKioskSignOut';

const KioskSessionGuard: React.FC = () => {
  const { isKiosk } = useAuth();
  const signOut = useKioskSignOut();
  const [left, setLeft] = useState<number>(() => kioskIdleLeft());

  useEffect(() => {
    if (!isKiosk) return;
    touchKiosk();
    const active = () => touchKiosk();
    const events = ['pointerdown', 'pointermove', 'keydown', 'input', 'wheel'] as const;
    events.forEach(ev => window.addEventListener(ev, active, true));
    const tick = setInterval(() => setLeft(kioskIdleLeft()), 1000);
    return () => { events.forEach(ev => window.removeEventListener(ev, active, true)); clearInterval(tick); };
  }, [isKiosk]);

  useEffect(() => { if (isKiosk && left <= 0) signOut(); }, [isKiosk, left, signOut]);

  if (!isKiosk) return null;
  return (
    <>
      <OnScreenKeyboard />
      <DragScroll />
      {left > 0 && left <= KIOSK_WARN_MS && (
        <div data-testid="kiosk-idle-warning" role="alertdialog" aria-label="Signing out soon"
          onPointerDown={() => { touchKiosk(); setLeft(kioskIdleLeft()); }}
          style={{ position: 'fixed', inset: 0, zIndex: 300, background: 'rgba(2,6,23,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="sg-card" style={{ margin: 0, maxWidth: 460, textAlign: 'center', padding: '22px 26px' }}>
            <IonIcon icon={timeOutline} style={{ fontSize: 44, color: 'var(--sg-amber)' }} />
            <div style={{ fontSize: 22, fontWeight: 800, marginTop: 6 }}>Still there?</div>
            <div style={{ fontSize: 16, color: 'var(--sg-muted)', margin: '6px 0 16px' }}>
              The display signs out in <b style={{ color: 'var(--sg-text)' }}>{Math.ceil(left / 1000)} s</b> because nobody has touched it.
              Tap anywhere to stay signed in.
            </div>
            <button type="button" className="sg-kbtn" onPointerDown={e => { e.stopPropagation(); signOut(); }}>Sign out now</button>
          </div>
        </div>
      )}
    </>
  );
};

export default KioskSessionGuard;
