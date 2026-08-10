export function getPrivacySafeImageUrl(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || typeof window === 'undefined') return undefined;

  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    if (parsed.origin === window.location.origin) return parsed.toString();
    if (window.POLI_TRACK_RUNTIME_CONFIG?.allowRemoteMedia !== true) return undefined;

    if (parsed.protocol === 'http:') parsed.protocol = 'https:';
    return parsed.toString();
  } catch {
    return undefined;
  }
}
