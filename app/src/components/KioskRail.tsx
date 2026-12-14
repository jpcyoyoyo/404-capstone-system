/**
 * Touch menu down the left edge of the greenhouse display while someone is signed in on it
 * (14 Dec 2026). Home is the wall display (/kiosk); the other buttons open the same pages as the
 * phone app (/tabs/...), with the same rules (a viewer sees but cannot control, safety locks
 * disable buttons). The bottom shows who is signed in, the idle sign-out and a Sign out button.
 */
import React, { useEffect, useState } from 'react';
import { IonIcon } from '@ionic/react';
import { useHistory, useLocation } from 'react-router-dom';
import {
  homeOutline, pulseOutline, optionsOutline, waterOutline, notificationsOutline, calendarOutline,
  analyticsOutline, speedometerOutline, flashOutline, settingsOutline, logOutOutline,
} from 'ionicons/icons';
import { useGreenhouse } from '../providers/GreenhouseProvider';
import { useAuth } from '../contexts/AuthContext';
import { initials } from './format';
import { kioskHome, kioskIdleLeft, mmss } from './kioskIdle';
import { useKioskSignOut } from './useKioskSignOut';

interface RailItem { label: string; icon: string; path: string; match?: string[]; energy?: boolean; alerts?: boolean }

const KIOSK_RAIL: RailItem[] = [
  { label: 'Home',        icon: homeOutline,          path: '/kiosk' },
  { label: 'Live',        icon: pulseOutline,         path: '/tabs/live-monitor' },
  { label: 'Controls',    icon: optionsOutline,       path: '/tabs/controls' },
  { label: 'Nutrients',   icon: waterOutline,         path: '/tabs/fertigation' },
  { label: 'Alerts',      icon: notificationsOutline, path: '/tabs/alerts', match: ['/tabs/alert-detail'], alerts: true },
  { label: 'Thresholds',  icon: calendarOutline,      path: '/tabs/schedules' },
  { label: 'Records',     icon: analyticsOutline,     path: '/tabs/records' },
  { label: 'Calibrate',   icon: speedometerOutline,   path: '/tabs/calibration' },
  { label: 'Power',       icon: flashOutline,         path: '/tabs/energy', energy: true },
  { label: 'Settings',    icon: settingsOutline,      path: '/tabs/settings' },
];

const KioskRail: React.FC = () => {
  const history = useHistory();
  const { pathname } = useLocation();
  const { meta, unackedCount, mode } = useGreenhouse();
  const { session, isAdmin } = useAuth();
  const signOut = useKioskSignOut();
  const [left, setLeft] = useState(() => kioskIdleLeft());
  useEffect(() => { const id = setInterval(() => setLeft(kioskIdleLeft()), 1000); return () => clearInterval(id); }, []);

  const isActive = (it: RailItem) => [it.path, ...(it.match ?? [])].some(p => pathname === p || pathname.startsWith(p + '/'));
  const go = (path: string) => { if (pathname !== path) history.push(path === '/kiosk' ? kioskHome() : path); };
  const user = session?.user;

  return (
    <nav className="sg-krail" aria-label="Display menu" data-testid="kiosk-rail">
      <div className="sg-krail-scroll">
        {KIOSK_RAIL.filter(i => !i.energy || meta.capabilities.energy).map(it => (
          <button key={it.path} type="button" className={`sg-krail-item${isActive(it) ? ' active' : ''}`} onClick={() => go(it.path)}
            aria-current={isActive(it) ? 'page' : undefined}>
            <span className="sg-krail-icon">
              <IonIcon icon={it.icon} />
              {it.alerts && unackedCount > 0 && <span className="sg-krail-badge">{unackedCount}</span>}
            </span>
            <span className="sg-krail-label">{it.label}</span>
          </button>
        ))}
      </div>
      <div className="sg-krail-foot">
        <button type="button" className={`sg-krail-user${pathname === '/tabs/profile' ? ' active' : ''}`} onClick={() => go('/tabs/profile')}
          title={user ? `${user.name} (${isAdmin ? 'administrator' : 'viewer'})` : ''}>
          <span className="sg-krail-avatar">{initials(user?.name ?? '?')}</span>
          <span className="sg-krail-uname">{user?.name.split(' ')[0] ?? ''}</span>
          <span className="sg-krail-role">{mode === 'demo' ? 'demo' : isAdmin ? 'admin' : 'viewer'}</span>
        </button>
        <div className="sg-krail-idle" title="Signs out by itself after 5 minutes untouched">{mmss(left)}</div>
        <button type="button" className="sg-krail-item sg-krail-out" onClick={signOut} data-testid="kiosk-signout">
          <span className="sg-krail-icon"><IonIcon icon={logOutOutline} /></span>
          <span className="sg-krail-label">Sign out</span>
        </button>
      </div>
    </nav>
  );
};

export default KioskRail;
