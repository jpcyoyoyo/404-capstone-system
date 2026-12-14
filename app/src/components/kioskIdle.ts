/**
 * Idle clock for a sign-in on the greenhouse display (14 Dec 2026). The display hangs in the
 * greenhouse where anyone can reach it, so a signed-in session ends by itself after 5 minutes
 * with no touch, key or mouse input; the last 30 seconds show a warning
 * (components/KioskSessionGuard.tsx). Kept outside React so every page shares one clock.
 */
export const KIOSK_IDLE_MS = 5 * 60_000;
export const KIOSK_WARN_MS = 30_000;

let last = Date.now();

/** Any input on the display counts as someone being there. */
export function touchKiosk(now = Date.now()): void { last = now; }

/** Milliseconds left before the idle sign-out (0 = time is up). */
export function kioskIdleLeft(now = Date.now()): number {
  return Math.max(0, KIOSK_IDLE_MS - (now - last));
}

/** "4:05" for the time left. */
export function mmss(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The wall display's address as it was opened (with ?demo=1, ?token= or ?api=), so Home, sign-out
 *  and the idle sign-out return to the same display. Set by pages/Kiosk.tsx. */
let home = '/kiosk';
export function setKioskHome(search: string): void { home = `/kiosk${search}`; }
export function kioskHome(): string { return home; }
