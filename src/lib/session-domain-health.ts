export const SESSION_BAD_DOMAIN_TTL_MS = 10 * 60 * 1000;

const SESSION_STORAGE_KEY = 'katelyatv:session-dead-domains:v1';

interface SessionDeadDomainEntry {
  host: string;
  recordedAt: number;
  expiresAt: number;
  status?: number | null;
  reason?: string;
}

const memoryDeadDomains = new Map<string, SessionDeadDomainEntry>();
let hydratedFromStorage = false;

function getSessionStorageSafe(): Storage | null {
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'sessionStorage' in globalThis &&
      globalThis.sessionStorage
    ) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore SecurityError / unavailable sessionStorage in SSR or restricted browsers.
  }
  return null;
}

function ensureHydratedFromStorage(): void {
  if (hydratedFromStorage) {
    return;
  }
  hydratedFromStorage = true;

  const storage = getSessionStorageSafe();
  if (!storage) {
    return;
  }

  try {
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (!raw) {
      return;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return;
    }
    for (const item of parsed) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const record = item as Partial<SessionDeadDomainEntry>;
      const host = extractNormalizedPlaybackHost(record.host);
      if (
        !host ||
        typeof record.recordedAt !== 'number' ||
        !Number.isFinite(record.recordedAt) ||
        typeof record.expiresAt !== 'number' ||
        !Number.isFinite(record.expiresAt)
      ) {
        continue;
      }
      const existing = memoryDeadDomains.get(host);
      if (!existing || record.expiresAt > existing.expiresAt) {
        memoryDeadDomains.set(host, {
          host,
          recordedAt: record.recordedAt,
          expiresAt: record.expiresAt,
          ...(record.status !== undefined ? { status: record.status } : {}),
          ...(typeof record.reason === 'string'
            ? { reason: record.reason }
            : {}),
        });
      }
    }
  } catch {
    // Ignore malformed or inaccessible sessionStorage data.
  }
}

function persistToStorage(): void {
  const storage = getSessionStorageSafe();
  if (!storage) {
    return;
  }

  try {
    if (memoryDeadDomains.size === 0) {
      storage.removeItem(SESSION_STORAGE_KEY);
      return;
    }
    storage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify(Array.from(memoryDeadDomains.values()))
    );
  } catch {
    // Ignore QuotaExceededError / SecurityError in private browsing or SSR.
  }
}

function pruneExpiredDomains(nowMs: number): void {
  let changed = false;
  memoryDeadDomains.forEach((entry, host) => {
    if (nowMs > entry.expiresAt) {
      memoryDeadDomains.delete(host);
      changed = true;
    }
  });
  if (changed) {
    persistToStorage();
  }
}

export function extractNormalizedPlaybackHost(
  urlOrDomain: string | null | undefined
): string | null {
  if (typeof urlOrDomain !== 'string') {
    return null;
  }

  const trimmed = urlOrDomain.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }

  // Reject relative paths so path segments are never misinterpreted as hostnames.
  if (
    (trimmed.startsWith('/') && !trimmed.startsWith('//')) ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return null;
  }

  let candidate = trimmed;
  if (trimmed.startsWith('//')) {
    candidate = `https:${trimmed}`;
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) {
      return null;
    }
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:\/|$))/.test(trimmed)) {
    // Reject non-http(s) schemes such as javascript:, data:, blob:, mailto:.
    return null;
  } else {
    candidate = `https://${trimmed}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname.trim().toLowerCase().replace(/\.+$/, '');
    if (!host || host.startsWith('.') || host.includes('..')) {
      return null;
    }
    return host;
  } catch {
    return null;
  }
}

export function recordSessionDeadDomain(
  urlOrDomain: string | null | undefined,
  options?: { status?: number | null; reason?: string; nowMs?: number }
): void {
  const host = extractNormalizedPlaybackHost(urlOrDomain);
  if (!host) {
    return;
  }

  ensureHydratedFromStorage();
  const nowMs =
    typeof options?.nowMs === 'number' && Number.isFinite(options.nowMs)
      ? options.nowMs
      : Date.now();

  pruneExpiredDomains(nowMs);
  memoryDeadDomains.set(host, {
    host,
    recordedAt: nowMs,
    expiresAt: nowMs + SESSION_BAD_DOMAIN_TTL_MS,
    ...(options?.status !== undefined ? { status: options.status } : {}),
    ...(typeof options?.reason === 'string' ? { reason: options.reason } : {}),
  });
  persistToStorage();
}

export function isSessionDeadDomain(
  urlOrDomain: string | null | undefined,
  nowMs = Date.now()
): boolean {
  const host = extractNormalizedPlaybackHost(urlOrDomain);
  if (!host) {
    return false;
  }

  ensureHydratedFromStorage();
  pruneExpiredDomains(nowMs);
  return memoryDeadDomains.has(host);
}

export function getActiveSessionDeadDomains(nowMs = Date.now()): Set<string> {
  ensureHydratedFromStorage();
  pruneExpiredDomains(nowMs);
  return new Set(memoryDeadDomains.keys());
}

export function clearSessionDeadDomain(
  urlOrDomain: string | null | undefined
): void {
  const host = extractNormalizedPlaybackHost(urlOrDomain);
  if (!host) {
    return;
  }

  ensureHydratedFromStorage();
  if (memoryDeadDomains.delete(host)) {
    persistToStorage();
  }
}

export function resetSessionDeadDomainsForTests(): void {
  memoryDeadDomains.clear();
  hydratedFromStorage = false;
  const storage = getSessionStorageSafe();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}
