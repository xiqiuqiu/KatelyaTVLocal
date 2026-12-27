import { extractNormalizedPlaybackHost } from '@/lib/session-domain-health';

export type NetworkRegion = 'cn' | 'overseas';

export type SourceRouteProfile =
  | 'cn-direct'
  | 'cn-hybrid'
  | 'cn-geofenced'
  | 'global';

export const CF_DATACENTER_GEOFENCE_STATUSES = [403, 444] as const;

export const CF_TRUE_DEAD_HTTP_STATUSES = [404, 410, 451] as const;

const CF_DATACENTER_GEOFENCE_STATUS_SET: ReadonlySet<number> = new Set(
  CF_DATACENTER_GEOFENCE_STATUSES
);

const CN_DIRECT_SITE_KEYS: ReadonlySet<string> = new Set(['zy360', 'aqy']);

const CN_DIRECT_DOMAIN_SUFFIXES = ['maowushi.com', 'ly166.com'] as const;

const CN_HYBRID_SITE_KEYS: ReadonlySet<string> = new Set([
  'jinyingzy',
  'jyzyapi',
  'jyzyapi_provide',
  'hongniuzy2',
  'hongniuzy3',
]);

const CN_HYBRID_DOMAIN_SUFFIXES = ['kuktxu.com', 'bfvvs.com'] as const;

const CN_GEOFENCED_SITE_KEYS: ReadonlySet<string> = new Set([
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

const CN_GEOFENCED_DOMAIN_SUFFIXES = [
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

const CN_PRIOR_BASE_BOOST: Record<SourceRouteProfile, number> = {
  'cn-direct': 18,
  'cn-hybrid': 11,
  'cn-geofenced': 10,
  global: 0,
};

const CN_PRIOR_DECAY_HALF_LIFE_SAMPLES = 6;

export function isCfDatacenterGeoBlockStatus(status?: number | null): boolean {
  return (
    typeof status === 'number' &&
    Number.isInteger(status) &&
    CF_DATACENTER_GEOFENCE_STATUS_SET.has(status)
  );
}

export function normalizeNetworkRegion(value: unknown): NetworkRegion | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === 'cn' || normalized === 'overseas') {
    return normalized;
  }

  return null;
}

function normalizeCountryCode(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(normalized) || normalized === 'XX') {
    return null;
  }

  return normalized;
}

export function resolveRequestNetworkRegion(
  request: Request,
  clientHint?: NetworkRegion | null
): NetworkRegion {
  const normalizedHint = normalizeNetworkRegion(clientHint);
  if (normalizedHint) {
    return normalizedHint;
  }

  const requestCfCountry = normalizeCountryCode(
    (request as { cf?: { country?: unknown } }).cf?.country
  );
  const headerCountry = normalizeCountryCode(
    request.headers?.get('cf-ipcountry')
  );
  const country = requestCfCountry ?? headerCountry;

  if (!country || country === 'CN') {
    return 'cn';
  }

  return 'overseas';
}

function extractSiteKeyPrefix(sourceKeyOrSiteKey: string): string {
  const trimmed = sourceKeyOrSiteKey.trim().toLowerCase();
  if (!trimmed) {
    return '';
  }

  const hyphenIndex = trimmed.indexOf('-');
  return hyphenIndex === -1 ? trimmed : trimmed.slice(0, hyphenIndex);
}

function matchesDomainSuffix(
  host: string,
  suffixes: readonly string[]
): boolean {
  return suffixes.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  );
}

export function getSourceRouteProfile(
  sourceKeyOrSiteKey: string,
  playbackDomain?: string | null
): SourceRouteProfile {
  const host = extractNormalizedPlaybackHost(playbackDomain);
  if (host) {
    if (matchesDomainSuffix(host, CN_DIRECT_DOMAIN_SUFFIXES)) {
      return 'cn-direct';
    }
    if (matchesDomainSuffix(host, CN_HYBRID_DOMAIN_SUFFIXES)) {
      return 'cn-hybrid';
    }
    if (matchesDomainSuffix(host, CN_GEOFENCED_DOMAIN_SUFFIXES)) {
      return 'cn-geofenced';
    }
  }

  const siteKey =
    typeof sourceKeyOrSiteKey === 'string'
      ? extractSiteKeyPrefix(sourceKeyOrSiteKey)
      : '';

  if (siteKey) {
    if (CN_DIRECT_SITE_KEYS.has(siteKey)) {
      return 'cn-direct';
    }
    if (CN_HYBRID_SITE_KEYS.has(siteKey)) {
      return 'cn-hybrid';
    }
    if (CN_GEOFENCED_SITE_KEYS.has(siteKey)) {
      return 'cn-geofenced';
    }
  }

  return 'global';
}

export function computeDecayingCnPriorBoost(
  routeProfile: SourceRouteProfile,
  region: NetworkRegion,
  bucketSampleCount: number
): number {
  if (region !== 'cn') {
    return 0;
  }

  const base = CN_PRIOR_BASE_BOOST[routeProfile] ?? 0;
  if (base === 0) {
    return 0;
  }

  const safeSamples = Number.isFinite(bucketSampleCount)
    ? Math.max(0, bucketSampleCount)
    : 0;
  return Number(
    (base / (1 + safeSamples / CN_PRIOR_DECAY_HALF_LIFE_SAMPLES)).toFixed(2)
  );
}

export function parseBrowserSpeedKbps(
  speedLabel?: string | null
): number | null {
  if (typeof speedLabel !== 'string') {
    return null;
  }

  const trimmed = speedLabel.trim();
  if (!trimmed) {
    return null;
  }

  const match = trimmed.match(
    /^(\d+(?:\.\d+)?)\s*(gb\/s|mb\/s|kb\/s|b\/s|gbps|mbps|kbps|bps)$/i
  );
  if (!match) {
    return null;
  }

  const numericValue = Number(match[1]);
  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return null;
  }

  const rawUnit = match[2];
  const lowerUnit = rawUnit.toLowerCase();

  let speedKBps: number;
  if (lowerUnit.endsWith('bps')) {
    if (lowerUnit === 'gbps') {
      speedKBps = (numericValue * 1024 * 1024) / 8;
    } else if (lowerUnit === 'mbps') {
      speedKBps = (numericValue * 1024) / 8;
    } else if (lowerUnit === 'kbps') {
      speedKBps = numericValue / 8;
    } else {
      speedKBps = numericValue / (8 * 1024);
    }
  } else {
    // Distinguish Bytes/sec ('KB/s', 'MB/s') from bits/sec ('kb/s', 'mb/s').
    const unitLetter = rawUnit.charAt(rawUnit.length - 3);
    const isBits = unitLetter === 'b';
    let multiplier = 1;
    if (lowerUnit.startsWith('g')) {
      multiplier = 1024 * 1024;
    } else if (lowerUnit.startsWith('m')) {
      multiplier = 1024;
    } else if (lowerUnit.startsWith('k')) {
      multiplier = 1;
    } else {
      multiplier = 1 / 1024;
    }
    speedKBps = isBits
      ? (numericValue * multiplier) / 8
      : numericValue * multiplier;
  }

  if (!Number.isFinite(speedKBps) || speedKBps <= 0) {
    return null;
  }

  return Number(speedKBps.toFixed(2));
}
