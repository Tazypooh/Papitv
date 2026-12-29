import { Stream } from "@movie-web/providers";

const preloaded = new Set<string>();

/**
 * Warms the DNS/TLS connection and the HTTP cache for the stream that was just
 * picked, while the player UI is still mounting. The manifest is already on its
 * way by the time the display asks for it, so playback starts sooner.
 */
export function preloadStream(stream: Stream | null | undefined) {
  if (!stream || stream.type !== "hls" || !stream.playlist) return;
  const url = stream.playlist;
  if (preloaded.has(url)) return;
  if (preloaded.size > 100) preloaded.clear();
  preloaded.add(url);
  try {
    fetch(url, { mode: "cors", credentials: "same-origin" })
      .then((response) => response.text())
      .then(() => undefined)
      .catch(() => undefined);
  } catch {
    preloaded.delete(url);
  }
}
