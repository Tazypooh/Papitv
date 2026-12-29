export function runtimeOrigin(): string {
  return typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
    ? window.location.origin
    : "http://localhost";
}

export function makeProxyUrl(destination: string, extraParams?: Record<string, string>): string {
  const origin = runtimeOrigin();
  // Stream paths end in .m3u8 / .mp4 so casters and sniffers (Web Video Caster) see them as media.
  let path = extraParams?.rewrite === "m3u8" ? "/stream.m3u8" : "/proxy";
  if (path === "/proxy") {
    try {
      if (new URL(destination).pathname.toLowerCase().endsWith(".mp4")) path = "/stream.mp4";
    } catch {
      // keep the plain proxy path
    }
  }
  const proxyUrl = new URL(path, origin);
  proxyUrl.searchParams.set("destination", destination);
  for (const [key, value] of Object.entries(extraParams ?? {})) {
    proxyUrl.searchParams.set(key, value);
  }
  return proxyUrl.toString();
}
