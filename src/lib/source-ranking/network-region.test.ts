import {
  CF_DATACENTER_GEOFENCE_STATUSES,
  CF_TRUE_DEAD_HTTP_STATUSES,
  computeDecayingCnPriorBoost,
  getSourceRouteProfile,
  isCfDatacenterGeoBlockStatus,
  normalizeNetworkRegion,
  parseBrowserSpeedKbps,
  resolveRequestNetworkRegion,
} from '@/lib/source-ranking/network-region';

function makeRequest(options?: {
  headers?: Record<string, string>;
  cfCountry?: unknown;
}): Request {
  const headersMap = new Map<string, string>();
  Object.entries(options?.headers || {}).forEach(([k, v]) => {
    headersMap.set(k.toLowerCase(), v);
  });
  const req = {
    headers: {
      get: (key: string) => headersMap.get(key.toLowerCase()) ?? null,
    },
    ...(options?.cfCountry !== undefined
      ? { cf: { country: options.cfCountry } }
      : {}),
  };
  return req as unknown as Request;
}

describe('network-region', () => {
  it('exposes exact CF geofence and true-dead HTTP status lists', () => {
    expect(CF_DATACENTER_GEOFENCE_STATUSES).toEqual([403, 444]);
    expect(CF_TRUE_DEAD_HTTP_STATUSES).toEqual([404, 410, 451]);

    expect(isCfDatacenterGeoBlockStatus(403)).toBe(true);
    expect(isCfDatacenterGeoBlockStatus(444)).toBe(true);
    expect(isCfDatacenterGeoBlockStatus(404)).toBe(false);
    expect(isCfDatacenterGeoBlockStatus(410)).toBe(false);
    expect(isCfDatacenterGeoBlockStatus(451)).toBe(false);
    expect(isCfDatacenterGeoBlockStatus(500)).toBe(false);
    expect(isCfDatacenterGeoBlockStatus(200)).toBe(false);
    expect(isCfDatacenterGeoBlockStatus(null)).toBe(false);
    expect(isCfDatacenterGeoBlockStatus(undefined)).toBe(false);
  });

  it('normalizes only valid network regions', () => {
    expect(normalizeNetworkRegion('cn')).toBe('cn');
    expect(normalizeNetworkRegion(' CN ')).toBe('cn');
    expect(normalizeNetworkRegion('overseas')).toBe('overseas');
    expect(normalizeNetworkRegion('Overseas')).toBe('overseas');
    expect(normalizeNetworkRegion('us')).toBeNull();
    expect(normalizeNetworkRegion('')).toBeNull();
    expect(normalizeNetworkRegion(null)).toBeNull();
    expect(normalizeNetworkRegion(undefined)).toBeNull();
    expect(normalizeNetworkRegion(123)).toBeNull();
  });

  it('resolves request network region with clientHint > request.cf.country > cf-ipcountry > cn fallback', () => {
    // Explicit clientHint wins over request country
    expect(
      resolveRequestNetworkRegion(
        makeRequest({ cfCountry: 'US', headers: { 'cf-ipcountry': 'US' } }),
        'cn'
      )
    ).toBe('cn');
    expect(
      resolveRequestNetworkRegion(
        makeRequest({ cfCountry: 'CN', headers: { 'cf-ipcountry': 'CN' } }),
        'overseas'
      )
    ).toBe('overseas');

    // request.cf.country
    expect(resolveRequestNetworkRegion(makeRequest({ cfCountry: 'CN' }))).toBe(
      'cn'
    );
    expect(resolveRequestNetworkRegion(makeRequest({ cfCountry: 'cn' }))).toBe(
      'cn'
    );
    expect(resolveRequestNetworkRegion(makeRequest({ cfCountry: 'US' }))).toBe(
      'overseas'
    );
    expect(resolveRequestNetworkRegion(makeRequest({ cfCountry: 'JP' }))).toBe(
      'overseas'
    );

    // cf-ipcountry header (case-insensitive)
    expect(
      resolveRequestNetworkRegion(
        makeRequest({ headers: { 'CF-IPCountry': 'CN' } })
      )
    ).toBe('cn');
    expect(
      resolveRequestNetworkRegion(
        makeRequest({ headers: { 'cf-ipcountry': 'sg' } })
      )
    ).toBe('overseas');

    // Unknown / missing / XX falls back to 'cn'
    expect(resolveRequestNetworkRegion(makeRequest())).toBe('cn');
    expect(resolveRequestNetworkRegion(makeRequest({ cfCountry: 'XX' }))).toBe(
      'cn'
    );
    expect(
      resolveRequestNetworkRegion(
        makeRequest({ headers: { 'cf-ipcountry': 'T1' } })
      )
    ).toBe('cn');
  });

  it('classifies source route profiles by siteKey prefix or normalized playback domain', () => {
    // cn-direct
    expect(getSourceRouteProfile('zy360-12345')).toBe('cn-direct');
    expect(getSourceRouteProfile('aqy')).toBe('cn-direct');
    expect(
      getSourceRouteProfile('custom-1', 'https://cdn.maowushi.com/ep1.m3u8')
    ).toBe('cn-direct');
    expect(getSourceRouteProfile('custom-2', 'v.ly166.com')).toBe('cn-direct');

    // cn-hybrid
    expect(getSourceRouteProfile('jinyingzy-88')).toBe('cn-hybrid');
    expect(getSourceRouteProfile('jyzyapi_provide-10')).toBe('cn-hybrid');
    expect(getSourceRouteProfile('hongniuzy2')).toBe('cn-hybrid');
    expect(getSourceRouteProfile('hongniuzy3-44')).toBe('cn-hybrid');
    expect(getSourceRouteProfile('unknown-1', 'play.kuktxu.com')).toBe(
      'cn-hybrid'
    );
    expect(getSourceRouteProfile('unknown-2', 'cdn.bfvvs.com')).toBe(
      'cn-hybrid'
    );

    // cn-geofenced
    expect(getSourceRouteProfile('subo-1')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('subocaiji-2')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('dyttzy-3')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('FFZY-4')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('ffzyapi-5')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('ffzynew-6')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('jisu-7')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('ukuzy-8')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('xinlang-9')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('wujinapi_cc-10')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('zuidazy-11')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('huyaapi-12')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('hhzyapi-13')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('guangsuapi-14')).toBe('cn-geofenced');
    expect(getSourceRouteProfile('other-1', 'play.xluuss.com')).toBe(
      'cn-geofenced'
    );
    expect(
      getSourceRouteProfile('other-2', 'https://v.dyttzyv.com/1.m3u8')
    ).toBe('cn-geofenced');
    expect(getSourceRouteProfile('other-3', 'cdn.ffzy-online2.com')).toBe(
      'cn-geofenced'
    );
    expect(getSourceRouteProfile('other-4', 'a.hhuus.com')).toBe(
      'cn-geofenced'
    );

    // global (including spoofed suffix domains that don't match subdomain boundary)
    expect(getSourceRouteProfile('mdzy-123', 'play.modujx13.com')).toBe(
      'global'
    );
    expect(getSourceRouteProfile('other-5', 'fake-maowushi.com')).toBe(
      'global'
    );
    expect(getSourceRouteProfile('alpha')).toBe('global');
  });

  it('computes decaying CN prior boost and returns 0 for overseas or global', () => {
    expect(computeDecayingCnPriorBoost('cn-direct', 'cn', 0)).toBe(18);
    expect(computeDecayingCnPriorBoost('cn-direct', 'cn', 6)).toBe(9);
    expect(computeDecayingCnPriorBoost('cn-direct', 'cn', 12)).toBe(6);
    expect(computeDecayingCnPriorBoost('cn-hybrid', 'cn', 0)).toBe(11);
    expect(computeDecayingCnPriorBoost('cn-geofenced', 'cn', 0)).toBe(10);
    expect(computeDecayingCnPriorBoost('cn-geofenced', 'cn', 3)).toBe(6.67);
    expect(computeDecayingCnPriorBoost('global', 'cn', 0)).toBe(0);

    expect(computeDecayingCnPriorBoost('cn-direct', 'overseas', 0)).toBe(0);
    expect(computeDecayingCnPriorBoost('cn-hybrid', 'overseas', 0)).toBe(0);
    expect(computeDecayingCnPriorBoost('cn-geofenced', 'overseas', 0)).toBe(0);

    // Negative sample counts clamp to 0
    expect(computeDecayingCnPriorBoost('cn-direct', 'cn', -5)).toBe(18);
  });

  it('parses browser speed labels to KB/s and rejects non-numeric placeholders', () => {
    expect(parseBrowserSpeedKbps('2.4 MB/s')).toBe(2457.6);
    expect(parseBrowserSpeedKbps('831.3 KB/s')).toBe(831.3);
    expect(parseBrowserSpeedKbps('1200 kbps')).toBe(150);
    expect(parseBrowserSpeedKbps('1200 kb/s')).toBe(150);
    expect(parseBrowserSpeedKbps('8 Mbps')).toBe(1024);
    expect(parseBrowserSpeedKbps('8 mb/s')).toBe(1024);
    expect(parseBrowserSpeedKbps('512 B/s')).toBe(0.5);

    expect(parseBrowserSpeedKbps('待检测，可尝试')).toBeNull();
    expect(parseBrowserSpeedKbps('未知')).toBeNull();
    expect(parseBrowserSpeedKbps('0 KB/s')).toBeNull();
    expect(parseBrowserSpeedKbps('-10 KB/s')).toBeNull();
    expect(parseBrowserSpeedKbps('')).toBeNull();
    expect(parseBrowserSpeedKbps(null)).toBeNull();
    expect(parseBrowserSpeedKbps(undefined)).toBeNull();
  });
});
