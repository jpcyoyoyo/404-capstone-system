import { normaliseBase } from '../api/client';

/**
 * The backup cloud server, tried when the saved cloud address does not answer. The Pi can feed one
 * (`ghctl cloud keep-as-backup` / `setup --backup`); the servers share GH_JWT_SECRET, so the same
 * accounts work on both. Empty since 14 Dec 2026: Railway's free trial ended the day the main server
 * moved to Hostinger, so there is no backup. Put an address here if one is set up again.
 */
export const BACKUP_CLOUD_URL = '';

/**
 * Cloud servers that no longer run. An app that saved one of them (the old built-in address was saved
 * with the settings) is moved to the built-in address instead of trying a dead server.
 */
export const RETIRED_CLOUD_URLS = ['https://404-capstone-system-production.up.railway.app'];

export function isRetiredCloud(url: string | null | undefined): boolean {
  return !!url && RETIRED_CLOUD_URLS.includes(normaliseBase(url));
}

/** Cloud addresses to try, in order: the saved one, then the backup if it is a different server. */
export function cloudCandidates(cloudUrl: string, backup: string = BACKUP_CLOUD_URL): string[] {
  const main = cloudUrl ? normaliseBase(cloudUrl) : '';
  const b = backup ? normaliseBase(backup) : '';
  return [main, b].filter((u, i, all) => u && all.indexOf(u) === i);
}
