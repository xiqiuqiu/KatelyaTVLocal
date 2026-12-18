/** Only for local deduplication. Never use this as a request URL or a log field. */
export function episodeMediaKey(url: string): string {
  try {
    const media = new URL(url, 'https://relative.invalid/');
    media.hash = '';
    // Preserve selectors such as ?id, ?url and ?quality on shared endpoints.
    for (const key of Array.from(media.searchParams.keys())) {
      if (
        /^(token|sign|signature|expires|auth_key|wssecret|wstime|x-amz-signature|x-amz-date|x-amz-expires)$/i.test(
          key
        )
      )
        media.searchParams.delete(key);
    }
    media.searchParams.sort();
    return media.href;
  } catch {
    return url;
  }
}
