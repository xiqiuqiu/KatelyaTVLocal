export type LocalNetworkRegion = 'cn' | 'overseas';

export type LocalSourceRouteProfile =
  | 'cn-direct'
  | 'cn-hybrid'
  | 'cn-geofenced'
  | 'global';

export const LOCAL_MEDIA_ROUTE_STORAGE_KEY = 'katelya_local_media_route_v1';
export const LOCAL_MEDIA_ROUTE_TTL_MS = 72 * 60 * 60 * 1000;
export const LOCAL_MEDIA_ROUTE_MAX_DOMAINS = 64;
export const LOCAL_MEDIA_ROUTE_MAX_SAMPLES_PER_DOMAIN = 6;

const LOCAL_GEOBLOCK_HTTP_STATUSES = new Set([403, 444]);

const CN_DIRECT_SITE_KEYS = new Set(['zy360', 'aqy']);
const CN_DIRECT_DOMAINS = ['maowushi.com', 'ly166.com'] as const;

const CN_HYBRID_SITE_KEYS = new Set([
  'jinyingzy',
  'jyzyapi',
  'jyzyapi_provide',
  'hongniuzy2',
  'hongniuzy3',
]);
const CN_HYBRID_DOMAINS = ['kuktxu.com', 'bfvvs.com'] as const;

const CN_GEOFENCED_SITE_KEYS = new Set([
  'subo',
  'subocaiji',
  'dyttzy',
  'ffzy',
  'ffzyapi',
  'ffzynew',
  'jisu',
  'ukuzy',
  'xinlang',
  'wujin',
  'wujinapi_cc',
  'wujinapi_com',
  'wujinapi_net',
  'zuid',
  'zuidazy',
  'huyaapi',
  'hhzyapi',
  'guangsuapi',
]);
const CN_GEOFENCED_DOMAINS = [
  'xluuss.com',
  'dyttzyv.com',
  'ffzy-ting.com',
  'ffzy-bofang.com',
  'ffzy-online2.com',
  'jisuzyv.com',
  'ukubf3.com',
  'gghhij.com',
  'zuidazym3u8.com',
  'huyall.com',
  'hhuus.com',
] as const;

interface LocalDomainSample {
  ok: boolean;
  startupTimeMs: number | null;
  speedKbps: number | null;
  httpStatus: number | null;
  routeProfile: LocalSourceRouteProfile;
  ts: number;
}

interface LocalDomainEntry {
  samples: LocalDomainSample[];
  updatedAt: number;
}

interface LocalMediaRouteStore {
  version: 1;
  domains: Record<string, LocalDomainEntry>;
}

export interface RecordLocalDomainOutcomeInput {
  domain?: string | null;
  sourceKey?: string | null;
  ok: boolean;
  startupTimeMs?: number | null;
  speedKbps?: number | null;
  httpStatus?: number | null;
  now?: number;
}

export interface LocalDomainAdjustment {
  scoreDelta: number;
  forceUnavailable: boolean;
  okCount: number;
  failCount: number;
  avgStartupMs: number | null;
  routeProfile: LocalSourceRouteProfile | null;
}

export interface LocalDomainPreferenceSortable {
  sourceKey: string;
  kind: 'direct' | 'unknown' | 'unavailable';
  domain?: string | null;
  rankScore?: number;
  pingTimeMs?: number | null;
  probeTimeMs?: number;
}

export interface ApplyLocalDomainOrderingOptions<
  T extends LocalDomainPreferenceSortable = LocalDomainPreferenceSortable
> {
  now?: number;
  networkRegion?: LocalNetworkRegion | null;
  resolveDomain?: (item: T) => string | null | undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTwo(value: number): number {
  return Number(value.toFixed(2));
}

function getSafeLocalStorage(): Storage | null {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function isValidRouteProfile(value: unknown): value is LocalSourceRouteProfile {
  return (
    value === 'cn-direct' ||
    value === 'cn-hybrid' ||
    value === 'cn-geofenced' ||
    value === 'global'
  );
}

function sanitizePositiveMetric(value?: number | null): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

function sanitizeHttpStatus(value?: number | null): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.trunc(value);
}

export function normalizeLocalDomain(input?: string | null): string | null {
  if (!input || typeof input !== 'string') {
    return null;
  }

  const trimmed = input.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }

  try {
    const candidate = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
    const host = new URL(candidate).hostname.toLowerCase().replace(/\.+$/, '');
    return host || null;
  } catch {
    return null;
  }
}

function extractSiteKey(sourceKey?: string | null): string | null {
  if (!sourceKey || typeof sourceKey !== 'string') {
    return null;
  }

  const trimmed = sourceKey.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }

  return trimmed;
}

function matchesDomainSuffix(
  host: string,
  domains: readonly string[]
): boolean {
  return domains.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

function matchSiteKeyProfile(
  sourceKey: string
): LocalSourceRouteProfile | null {
  const prefix = sourceKey.split('-')[0] || sourceKey;

  if (CN_DIRECT_SITE_KEYS.has(sourceKey) || CN_DIRECT_SITE_KEYS.has(prefix)) {
    return 'cn-direct';
  }
  if (CN_HYBRID_SITE_KEYS.has(sourceKey) || CN_HYBRID_SITE_KEYS.has(prefix)) {
    return 'cn-hybrid';
  }
  if (
    CN_GEOFENCED_SITE_KEYS.has(sourceKey) ||
    CN_GEOFENCED_SITE_KEYS.has(prefix)
  ) {
    return 'cn-geofenced';
  }

  return null;
}

function matchDomainProfile(host: string): LocalSourceRouteProfile | null {
  if (matchesDomainSuffix(host, CN_DIRECT_DOMAINS)) {
    return 'cn-direct';
  }
  if (matchesDomainSuffix(host, CN_HYBRID_DOMAINS)) {
    return 'cn-hybrid';
  }
  if (matchesDomainSuffix(host, CN_GEOFENCED_DOMAINS)) {
    return 'cn-geofenced';
  }

  return null;
}

export function classifyLocalSourceRouteProfile(
  sourceKey?: string | null,
  domain?: string | null
): LocalSourceRouteProfile {
  const normalizedHost = normalizeLocalDomain(domain);
  if (normalizedHost) {
    const domainProfile = matchDomainProfile(normalizedHost);
    if (domainProfile) {
      return domainProfile;
    }
  }

  const normalizedSiteKey = extractSiteKey(sourceKey);
  if (normalizedSiteKey) {
    const siteProfile = matchSiteKeyProfile(normalizedSiteKey);
    if (siteProfile) {
      return siteProfile;
    }
  }

  return 'global';
}

function readStore(): LocalMediaRouteStore {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return { version: 1, domains: {} };
  }

  try {
    const raw = storage.getItem(LOCAL_MEDIA_ROUTE_STORAGE_KEY);
    if (!raw) {
      return { version: 1, domains: {} };
    }

    const parsed = JSON.parse(raw) as Partial<LocalMediaRouteStore> | null;
    if (!parsed || typeof parsed !== 'object' || !parsed.domains) {
      return { version: 1, domains: {} };
    }

    const sanitizedDomains: Record<string, LocalDomainEntry> = {};
    for (const [key, entry] of Object.entries(parsed.domains)) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        !Array.isArray(entry.samples)
      ) {
        continue;
      }

      const samples: LocalDomainSample[] = [];
      for (const sample of entry.samples) {
        if (
          !sample ||
          typeof sample !== 'object' ||
          typeof sample.ok !== 'boolean' ||
          typeof sample.ts !== 'number' ||
          !Number.isFinite(sample.ts)
        ) {
          continue;
        }
        samples.push({
          ok: sample.ok,
          startupTimeMs: sanitizePositiveMetric(sample.startupTimeMs),
          speedKbps: sanitizePositiveMetric(sample.speedKbps),
          httpStatus: sanitizeHttpStatus(sample.httpStatus),
          routeProfile: isValidRouteProfile(sample.routeProfile)
            ? sample.routeProfile
            : 'global',
          ts: sample.ts,
        });
      }

      if (samples.length > 0) {
        const updatedAt =
          typeof entry.updatedAt === 'number' &&
          Number.isFinite(entry.updatedAt)
            ? entry.updatedAt
            : samples[samples.length - 1].ts;
        sanitizedDomains[key] = { samples, updatedAt };
      }
    }

    return { version: 1, domains: sanitizedDomains };
  } catch {
    return { version: 1, domains: {} };
  }
}

function writeStore(store: LocalMediaRouteStore): void {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return;
  }

  try {
    storage.setItem(LOCAL_MEDIA_ROUTE_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore SecurityError / QuotaExceededError in restricted environments.
  }
}

function filterFreshSamples(
  samples: LocalDomainSample[],
  now: number
): LocalDomainSample[] {
  return samples.filter(
    (sample) => now - sample.ts <= LOCAL_MEDIA_ROUTE_TTL_MS
  );
}

function pruneStore(
  store: LocalMediaRouteStore,
  now: number
): LocalMediaRouteStore {
  const freshEntries: Array<[string, LocalDomainEntry]> = [];

  for (const [domainKey, entry] of Object.entries(store.domains)) {
    const freshSamples = filterFreshSamples(entry.samples, now).slice(
      -LOCAL_MEDIA_ROUTE_MAX_SAMPLES_PER_DOMAIN
    );
    if (freshSamples.length === 0) {
      continue;
    }

    const updatedAt = freshSamples.reduce(
      (maxTs, sample) => Math.max(maxTs, sample.ts),
      0
    );
    freshEntries.push([domainKey, { samples: freshSamples, updatedAt }]);
  }

  freshEntries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const capped = freshEntries.slice(0, LOCAL_MEDIA_ROUTE_MAX_DOMAINS);

  return {
    version: 1,
    domains: Object.fromEntries(capped),
  };
}

function computeEntryStats(samples: LocalDomainSample[]): {
  okCount: number;
  failCount: number;
  avgStartupMs: number | null;
  avgSpeedKbps: number | null;
  hasConfirmedGeoBlock: boolean;
  routeProfile: LocalSourceRouteProfile | null;
} {
  if (samples.length === 0) {
    return {
      okCount: 0,
      failCount: 0,
      avgStartupMs: null,
      avgSpeedKbps: null,
      hasConfirmedGeoBlock: false,
      routeProfile: null,
    };
  }

  let okCount = 0;
  let failCount = 0;
  let startupSum = 0;
  let startupCount = 0;
  let speedSum = 0;
  let speedCount = 0;
  let hasConfirmedGeoBlock = false;

  for (const sample of samples) {
    if (sample.ok) {
      okCount += 1;
      if (sample.startupTimeMs !== null) {
        startupSum += sample.startupTimeMs;
        startupCount += 1;
      }
      if (sample.speedKbps !== null && sample.speedKbps > 0) {
        speedSum += sample.speedKbps;
        speedCount += 1;
      }
    } else {
      failCount += 1;
      if (
        sample.httpStatus !== null &&
        LOCAL_GEOBLOCK_HTTP_STATUSES.has(sample.httpStatus)
      ) {
        hasConfirmedGeoBlock = true;
      }
    }
  }

  const latestSample = samples[samples.length - 1];
  return {
    okCount,
    failCount,
    avgStartupMs: startupCount > 0 ? roundTwo(startupSum / startupCount) : null,
    avgSpeedKbps: speedCount > 0 ? roundTwo(speedSum / speedCount) : null,
    hasConfirmedGeoBlock,
    routeProfile: latestSample?.routeProfile ?? null,
  };
}

export function recordLocalDomainOutcome(
  input: RecordLocalDomainOutcomeInput
): void {
  const normalizedHost = normalizeLocalDomain(input.domain);
  const normalizedSiteKey = extractSiteKey(input.sourceKey);
  const storageKey =
    normalizedHost ?? (normalizedSiteKey ? `site:${normalizedSiteKey}` : null);

  if (!storageKey) {
    return;
  }

  const now =
    typeof input.now === 'number' && Number.isFinite(input.now)
      ? input.now
      : Date.now();
  const routeProfile = classifyLocalSourceRouteProfile(
    input.sourceKey,
    normalizedHost
  );

  const store = pruneStore(readStore(), now);
  const existingSamples = store.domains[storageKey]?.samples ?? [];
  const nextSample: LocalDomainSample = {
    ok: Boolean(input.ok),
    startupTimeMs: sanitizePositiveMetric(input.startupTimeMs),
    speedKbps: sanitizePositiveMetric(input.speedKbps),
    httpStatus: sanitizeHttpStatus(input.httpStatus),
    routeProfile,
    ts: now,
  };

  store.domains[storageKey] = {
    samples: [...existingSamples, nextSample].slice(
      -LOCAL_MEDIA_ROUTE_MAX_SAMPLES_PER_DOMAIN
    ),
    updatedAt: now,
  };

  writeStore(pruneStore(store, now));
}

export function getLocalDomainAdjustment(
  domain?: string | null,
  now: number = Date.now(),
  sourceKey?: string | null
): LocalDomainAdjustment {
  const normalizedHost = normalizeLocalDomain(domain);
  const siteFallbackKey = sourceKey ? `site:${extractSiteKey(sourceKey)}` : '';
  if (!normalizedHost && !siteFallbackKey) {
    return {
      scoreDelta: 0,
      forceUnavailable: false,
      okCount: 0,
      failCount: 0,
      avgStartupMs: null,
      routeProfile: null,
    };
  }

  const store = readStore();
  const entry =
    (normalizedHost ? store.domains[normalizedHost] : undefined) ??
    (siteFallbackKey ? store.domains[siteFallbackKey] : undefined);
  if (!entry) {
    return {
      scoreDelta: 0,
      forceUnavailable: false,
      okCount: 0,
      failCount: 0,
      avgStartupMs: null,
      routeProfile: null,
    };
  }

  const freshSamples = filterFreshSamples(entry.samples, now);
  if (freshSamples.length === 0) {
    return {
      scoreDelta: 0,
      forceUnavailable: false,
      okCount: 0,
      failCount: 0,
      avgStartupMs: null,
      routeProfile: null,
    };
  }

  const stats = computeEntryStats(freshSamples);
  const latestSample = freshSamples[freshSamples.length - 1];
  const trailingTwoFailed =
    freshSamples.length >= 2 &&
    !freshSamples[freshSamples.length - 1].ok &&
    !freshSamples[freshSamples.length - 2].ok;
  const latestIsGeoBlock =
    !latestSample.ok &&
    (latestSample.httpStatus === 403 || latestSample.httpStatus === 444);

  if (
    trailingTwoFailed ||
    latestIsGeoBlock ||
    (stats.okCount === 0 &&
      (stats.failCount >= 2 || stats.hasConfirmedGeoBlock))
  ) {
    return {
      scoreDelta: -55,
      forceUnavailable: true,
      okCount: stats.okCount,
      failCount: stats.failCount,
      avgStartupMs: stats.avgStartupMs,
      routeProfile: stats.routeProfile,
    };
  }

  if (!latestSample.ok) {
    return {
      scoreDelta: -25,
      forceUnavailable: false,
      okCount: stats.okCount,
      failCount: stats.failCount,
      avgStartupMs: stats.avgStartupMs,
      routeProfile: stats.routeProfile,
    };
  }

  const effectiveStartupMs = stats.avgStartupMs ?? 3500;
  const startupDelta = clamp(
    ((4500 - effectiveStartupMs) / 3000) * 20,
    -10,
    22
  );
  const speedBonus =
    stats.avgSpeedKbps !== null && stats.avgSpeedKbps >= 1500
      ? clamp(1 + ((stats.avgSpeedKbps - 1500) / 3000) * 3, 1, 4)
      : 0;

  return {
    scoreDelta: roundTwo(startupDelta + speedBonus),
    forceUnavailable: false,
    okCount: stats.okCount,
    failCount: stats.failCount,
    avgStartupMs: stats.avgStartupMs,
    routeProfile: stats.routeProfile,
  };
}

export function inferLocalMediaNetworkRegion(
  now: number = Date.now()
): LocalNetworkRegion | null {
  const store = readStore();
  let cnFailTotal = 0;
  let cnOkTotal = 0;
  let globalOkTotal = 0;

  for (const entry of Object.values(store.domains)) {
    const freshSamples = filterFreshSamples(entry.samples, now);
    if (freshSamples.length === 0) {
      continue;
    }

    const stats = computeEntryStats(freshSamples);
    const profile = stats.routeProfile;

    if (profile === 'cn-direct' || profile === 'cn-geofenced') {
      cnOkTotal += stats.okCount;
      cnFailTotal += stats.failCount;

      if (
        stats.okCount >= 1 &&
        stats.okCount >= stats.failCount &&
        (stats.avgStartupMs === null || stats.avgStartupMs < 4500)
      ) {
        return 'cn';
      }
    } else if (profile === 'global') {
      globalOkTotal += stats.okCount;
    }
  }

  if (cnFailTotal >= 2 && cnOkTotal === 0 && globalOkTotal >= 1) {
    return 'overseas';
  }

  return null;
}

function getKindTieBreaker(
  kind: LocalDomainPreferenceSortable['kind']
): number {
  switch (kind) {
    case 'direct':
      return 0;
    case 'unknown':
      return 1;
    case 'unavailable':
    default:
      return 2;
  }
}

export function applyLocalDomainPreferenceOrdering<
  T extends LocalDomainPreferenceSortable
>(results: T[], options?: ApplyLocalDomainOrderingOptions<T>): T[] {
  const now = options?.now ?? Date.now();
  const networkRegion =
    options?.networkRegion !== undefined
      ? options.networkRegion
      : inferLocalMediaNetworkRegion(now);

  const decorated = results.map((item) => {
    const domain =
      normalizeLocalDomain(item.domain) ??
      normalizeLocalDomain(options?.resolveDomain?.(item)) ??
      null;
    const adj = getLocalDomainAdjustment(domain, now, item.sourceKey);

    const hasRankScore =
      typeof item.rankScore === 'number' && Number.isFinite(item.rankScore);
    const hasNonNegativeRank = hasRankScore && (item.rankScore as number) >= 0;

    let priority: number;
    if (item.kind === 'unavailable' || adj.forceUnavailable) {
      priority = 2;
    } else if (item.kind === 'direct') {
      priority = 0;
    } else if (
      adj.okCount >= 1 &&
      !adj.forceUnavailable &&
      adj.scoreDelta >= 0
    ) {
      priority = 0;
    } else if (networkRegion === 'cn' && hasNonNegativeRank) {
      priority = 0;
    } else {
      priority = 1;
    }

    const effectiveScore = hasRankScore
      ? roundTwo((item.rankScore as number) + adj.scoreDelta)
      : adj.scoreDelta > 0
      ? roundTwo(50 + adj.scoreDelta)
      : Number.NEGATIVE_INFINITY;
    const unrankedDelta = hasRankScore ? 0 : adj.scoreDelta;
    const ping = item.pingTimeMs ?? item.probeTimeMs ?? Number.MAX_SAFE_INTEGER;

    // Project local forceUnavailable verdict onto returned result objects
    // while keeping server D1 `rankScore` untouched for telemetry/observability.
    const projectedItem: T = adj.forceUnavailable
      ? {
          ...item,
          kind: 'unavailable',
        }
      : item;

    return {
      item: projectedItem,
      priority,
      effectiveScore,
      unrankedDelta,
      kindTieBreaker: getKindTieBreaker(projectedItem.kind),
      ping,
    };
  });

  decorated.sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }

    if (a.effectiveScore !== b.effectiveScore) {
      return b.effectiveScore - a.effectiveScore;
    }

    if (a.unrankedDelta !== b.unrankedDelta) {
      return b.unrankedDelta - a.unrankedDelta;
    }

    if (a.kindTieBreaker !== b.kindTieBreaker) {
      return a.kindTieBreaker - b.kindTieBreaker;
    }

    if (a.ping !== b.ping) {
      return a.ping - b.ping;
    }

    return a.item.sourceKey.localeCompare(b.item.sourceKey);
  });

  return decorated.map((entry) => entry.item);
}

export function clearLocalMediaRouteMemory(): void {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return;
  }

  try {
    storage.removeItem(LOCAL_MEDIA_ROUTE_STORAGE_KEY);
  } catch {
    // Ignore SecurityError in restricted environments.
  }
}
