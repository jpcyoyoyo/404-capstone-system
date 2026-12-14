import { describe, expect, it } from 'vitest';
import { BACKUP_CLOUD_URL, cloudCandidates, isRetiredCloud } from './cloudAddress';

const BACKUP = 'https://backup.example.net';

// The app tries the saved cloud server, then a backup if one is set (none since Railway's trial ended, 14 Dec 2026).
describe('cloudCandidates', () => {
  it('tries the saved cloud server first, then the backup', () => {
    expect(cloudCandidates('https://greenhouse.example.com/', BACKUP)).toEqual(['https://greenhouse.example.com', BACKUP]);
  });
  it('does not try the same server twice', () => {
    expect(cloudCandidates(BACKUP + '/', BACKUP)).toEqual([BACKUP]);
  });
  it('uses the backup alone when no cloud address is saved', () => {
    expect(cloudCandidates('', BACKUP)).toEqual([BACKUP]);
  });
  it('tries only the saved server while no backup is set', () => {
    expect(BACKUP_CLOUD_URL).toBe('');
    expect(cloudCandidates('https://smartgreenhouse-tomasoppus.tech')).toEqual(['https://smartgreenhouse-tomasoppus.tech']);
  });
});

describe('isRetiredCloud', () => {
  it('knows the Railway address, with or without a trailing slash', () => {
    expect(isRetiredCloud('https://404-capstone-system-production.up.railway.app/')).toBe(true);
    expect(isRetiredCloud('https://smartgreenhouse-tomasoppus.tech')).toBe(false);
    expect(isRetiredCloud('')).toBe(false);
  });
});
