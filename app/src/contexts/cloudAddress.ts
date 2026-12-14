import { normaliseBase } from '../api/client';

/**
 * The backup cloud server (14 Dec 2026: Railway, kept when the main server moves to Hostinger). The
 * Pi sends it the same data (`ghctl cloud keep-as-backup`), so the app tries it when the saved cloud
 * address does not answer. Same accounts on both (the servers share GH_JWT_SECRET). Set to '' when
 * Railway is deleted.
 */
export const BACKUP_CLOUD_URL = 'https://404-capstone-system-production.up.railway.app';

/** Cloud addresses to try, in order: the saved one, then the backup if it is a different server. */
export function cloudCandidates(cloudUrl: string): string[] {
  const main = cloudUrl ? normaliseBase(cloudUrl) : '';
  const backup = BACKUP_CLOUD_URL ? normaliseBase(BACKUP_CLOUD_URL) : '';
  return [main, backup].filter((u, i, all) => u && all.indexOf(u) === i);
}
