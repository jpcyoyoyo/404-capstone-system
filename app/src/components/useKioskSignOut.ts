import { useCallback } from 'react';
import { useHistory } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { kioskHome } from './kioskIdle';

/** Signing out on the greenhouse display: leaves for the wall display first (so no page flashes the
 *  phone's sign-in screen), then signs out. Used by KioskRail and KioskSessionGuard. */
export function useKioskSignOut(): () => void {
  const history = useHistory();
  const { logout } = useAuth();
  return useCallback(() => { history.replace(kioskHome()); logout(); }, [history, logout]);
}
