import { describe, expect, it } from 'vitest';
import { BACKUP_CLOUD_URL, cloudCandidates } from './cloudAddress';

// The app tries the saved cloud server, then the backup (Railway kept after the move to Hostinger, 14 Dec 2026).
describe('cloudCandidates', () => {
  it('tries the saved cloud server first, then the backup', () => {
    expect(cloudCandidates('https://greenhouse.example.com/')).toEqual(['https://greenhouse.example.com', BACKUP_CLOUD_URL]);
  });
  it('does not try the same server twice', () => {
    expect(cloudCandidates(BACKUP_CLOUD_URL + '/')).toEqual([BACKUP_CLOUD_URL]);
  });
  it('uses the backup alone when no cloud address is saved', () => {
    expect(cloudCandidates('')).toEqual([BACKUP_CLOUD_URL]);
  });
});
