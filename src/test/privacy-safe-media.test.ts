import { afterEach, describe, expect, it } from 'vitest';
import { getPrivacySafeImageUrl } from '@/lib/privacy-safe-media';

describe('getPrivacySafeImageUrl', () => {
  afterEach(() => {
    window.POLI_TRACK_RUNTIME_CONFIG = {};
  });

  it('allows same-origin media without an opt-in', () => {
    expect(getPrivacySafeImageUrl('/media/portrait.png'))
      .toBe(new URL('/media/portrait.png', window.location.origin).toString());
  });

  it('blocks remote and active-content URLs by default', () => {
    window.POLI_TRACK_RUNTIME_CONFIG = {};
    expect(getPrivacySafeImageUrl('https://upload.wikimedia.org/portrait.jpg')).toBeUndefined();
    expect(getPrivacySafeImageUrl('data:image/svg+xml,<svg/>')).toBeUndefined();
    expect(getPrivacySafeImageUrl('javascript:alert(1)')).toBeUndefined();
  });

  it('upgrades explicitly enabled remote HTTP media to HTTPS', () => {
    window.POLI_TRACK_RUNTIME_CONFIG = { allowRemoteMedia: true };
    expect(getPrivacySafeImageUrl('http://commons.wikimedia.org/portrait.jpg'))
      .toBe('https://commons.wikimedia.org/portrait.jpg');
  });
});
