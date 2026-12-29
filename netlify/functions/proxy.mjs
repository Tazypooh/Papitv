import { rewriteHlsManifest } from "../../server/hlsProxy.mjs";
import { bytesToBase64 } from "../../server/proxyPayload.mjs";
import {
  applyProxyQueryHeaders,
  mapProxyRequestHeaders,
  mapProxyResponseHeaders,
  unwrapProxyDestination,
} from "../../server/proxyHeaders.mjs";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers": "*",
};
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";

function errorResponse(message, status) {
  return new Response(message, {
    status,
    headers: { ...CORS, "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
  });
}

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const requestUrl = new URL(req.url);
  if (requestUrl.searchParams.get("health") === "1") {
    const body = req.method === "HEAD" ? null : JSON.stringify({ ok: true, service: "papi-tv-proxy" });
    return new Response(body, {
      headers: { ...CORS, "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" },
    });
  }

  const rawDestination = requestUrl.searchParams.get("destination");
  if (!rawDestination) return errorResponse("missing destination", 400);

  const unwrapped = unwrapProxyDestination(rawDestination, requestUrl.host);
  const destination = unwrapped.destination;
  let destinationUrl;
  try {
    destinationUrl = new URL(destination);
  } catch {
    return errorResponse("destination must be an absolute HTTP(S) URL", 400);
  }
  if (!["http:", "https:"].includes(destinationUrl.protocol) || destinationUrl.username || destinationUrl.password) {
    return errorResponse("destination must be an absolute HTTP(S) URL", 400);
  }

  const queryParams = new URLSearchParams(requestUrl.searchParams);
  if (unwrapped.query) {
    for (const key of ["referer", "origin", "user-agent", "cookie", "rewrite", "b64"]) {
      const value = unwrapped.query.get(key);
      if (value && !queryParams.get(key)) queryParams.set(key, value);
    }
  }

  const headers = new Headers(applyProxyQueryHeaders(mapProxyRequestHeaders(req.headers), queryParams));
  if (!headers.has("user-agent")) headers.set("user-agent", DEFAULT_UA);
  if (!headers.has("accept")) headers.set("accept", "*/*");
  if (!headers.has("accept-language")) headers.set("accept-language", "en-US,en;q=0.9");

  try {
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
    const upstream = await fetch(destinationUrl.toString(), { method: req.method, headers, body, redirect: "follow" });
    const responseHeaders = new Headers({ ...CORS, ...mapProxyResponseHeaders(upstream.headers, upstream.url) });
    const contentTypeHeader = String(upstream.headers.get("content-type") || "").toLowerCase();
    if (queryParams.get("b64") === "1" && upstream.ok) {
      const encoded = bytesToBase64(new Uint8Array(await upstream.arrayBuffer()));
      responseHeaders.set("content-type", "text/plain; charset=utf-8");
      return new Response(encoded, { status: upstream.status, headers: responseHeaders });
    }
    if (
      queryParams.get("rewrite") === "m3u8" &&
      upstream.ok &&
      upstream.status !== 204 &&
      (contentTypeHeader.includes("mpegurl") || destinationUrl.pathname.toLowerCase().endsWith(".m3u8"))
    ) {
      const manifest = await upstream.text();
      const referer = queryParams.get("referer") || headers.get("referer") || "";
      const origin = queryParams.get("origin") || headers.get("origin") || "";
      const cookie = queryParams.get("cookie") || headers.get("cookie") || "";
      const userAgent = queryParams.get("user-agent") || headers.get("user-agent") || "";
      // Requests handled by the edge function keep their rewritten children on the
      // edge path too: some upstreams only answer the edge network.
      const childPaths = requestUrl.pathname.startsWith("/edge-proxy")
        ? { playlist: "/edge-proxy", file: "/edge-proxy" }
        : undefined;
      const rewritten = rewriteHlsManifest(
        manifest,
        upstream.url || destinationUrl.toString(),
        requestUrl.origin,
        referer,
        origin,
        cookie,
        childPaths,
        userAgent,
      );
      responseHeaders.set("content-type", "application/vnd.apple.mpegurl; charset=utf-8");
      return new Response(rewritten, { status: upstream.status, headers: responseHeaders });
    }

    const hasNoBody = req.method === "HEAD" || [204, 205, 304].includes(upstream.status);
    return new Response(hasNoBody ? null : upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return errorResponse("proxy upstream error", 502);
  }
};
