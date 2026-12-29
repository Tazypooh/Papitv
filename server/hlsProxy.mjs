export function rewriteHlsManifest(manifest, upstreamUrl, proxyBaseUrl, referer, origin, cookie, childPaths, userAgent) {
  const playlistPath = childPaths?.playlist || "/stream.m3u8";
  const filePath = childPaths?.file || "/proxy";
  // In a master playlist every URI line is a variant playlist, whatever its
  // file extension (some CDNs use .txt or extension-less paths). Those variants
  // still need the manifest rewrite when fetched next.
  const isMaster = /#EXT-X-STREAM-INF:/i.test(manifest);
  const proxyUri = (uri, playlistHint = false) => {
    let absolute;
    try {
      absolute = new URL(uri, upstreamUrl).toString();
    } catch {
      return uri;
    }
    if (!absolute.startsWith("http://") && !absolute.startsWith("https://")) return uri;

    let playlist = playlistHint;
    if (!playlist) {
      try {
        const path = new URL(absolute).pathname.toLowerCase();
        playlist = path.endsWith(".m3u8") || path.endsWith(".m3u");
      } catch {
        playlist = false;
      }
    }
    const proxied = new URL(playlist ? playlistPath : filePath, proxyBaseUrl);
    proxied.searchParams.set("destination", absolute);
    if (referer) proxied.searchParams.set("referer", referer);
    if (origin) proxied.searchParams.set("origin", origin);
    if (cookie) proxied.searchParams.set("cookie", cookie);
    if (userAgent) proxied.searchParams.set("user-agent", userAgent);
    if (playlist) proxied.searchParams.set("rewrite", "m3u8");
    return proxied.toString();
  };

  return manifest
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        // Media renditions and I-frame playlists are playlists; keys and init
        // maps are media files.
        const playlistTag = /^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF):/i.test(trimmed);
        return trimmed.replace(/URI="([^"]+)"/g, (_match, uri) => `URI="${proxyUri(uri, playlistTag)}"`);
      }
      return proxyUri(trimmed, isMaster);
    })
    .join("\n");
}
