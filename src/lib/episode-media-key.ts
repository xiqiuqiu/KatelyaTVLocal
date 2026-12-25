export const VOLATILE_MEDIA_QUERY_PARAM_RE =
  /^(token|sign|signature|expires|expire|exp|auth_key|auth|wssecret|wstime|x-amz-signature|x-amz-date|x-amz-expires|key|t|ts|time|e|md5|hash|txsecret|txtime|verify)$/i;

function extractSortedVolatileParams(url: URL): string {
  const entries: Array<[string, string]> = [];
  url.searchParams.forEach((value, key) => {
    if (VOLATILE_MEDIA_QUERY_PARAM_RE.test(key)) {
      entries.push([key.toLowerCase(), value]);
    }
  });
  entries.sort((left, right) =>
    left[0] === right[0]
      ? left[1].localeCompare(right[1])
      : left[0].localeCompare(right[0])
  );
  return JSON.stringify(entries);
}

/** Only for local deduplication. Never use this as a request URL or a log field. */
export function episodeMediaKey(url: string): string {
  try {
    const media = new URL(url, 'https://relative.invalid/');
    if (media.protocol === 'http:') {
      media.protocol = 'https:';
    }
    media.hash = '';
    // Preserve selectors such as ?id, ?url and ?quality on shared endpoints.
    for (const key of Array.from(media.searchParams.keys())) {
      if (VOLATILE_MEDIA_QUERY_PARAM_RE.test(key)) {
        media.searchParams.delete(key);
      }
    }
    media.searchParams.sort();
    return media.href;
  } catch {
    return url;
  }
}

/**
 * Returns true when two URLs normalize to the same `episodeMediaKey` but carry
 * different volatile signing/auth query parameters (used to allow retrying an
 * alternate tokenized alias after an HTTP 401/403 auth expiry).
 */
export function sharesEpisodeMediaKeyWithDifferentToken(
  urlA: string,
  urlB: string
): boolean {
  if (!urlA || !urlB) {
    return false;
  }
  if (episodeMediaKey(urlA) !== episodeMediaKey(urlB)) {
    return false;
  }

  try {
    const parsedA = new URL(urlA, 'https://relative.invalid/');
    const parsedB = new URL(urlB, 'https://relative.invalid/');
    return (
      extractSortedVolatileParams(parsedA) !==
      extractSortedVolatileParams(parsedB)
    );
  } catch {
    return urlA !== urlB;
  }
}
