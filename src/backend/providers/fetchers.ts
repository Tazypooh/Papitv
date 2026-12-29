import { Fetcher, makeStandardFetcher } from "@movie-web/providers";

import { sendExtensionRequest } from "@/backend/extension/messaging";
import { getApiToken, setApiToken } from "@/backend/helpers/providerApi";
import { getProviderApiUrls, getProxyUrls } from "@/utils/proxyUrls";

import { convertBodyToObject, getBodyTypeFromBody } from "../extension/request";

function makeLoadbalancedList(getter: () => string[]) {
  let listIndex = -1;
  return () => {
    const fetchers = getter();
    if (listIndex === -1 || listIndex >= fetchers.length) {
      listIndex = Math.floor(Math.random() * fetchers.length);
    }
    const proxyUrl = fetchers[listIndex];
    listIndex = (listIndex + 1) % fetchers.length;
    return proxyUrl;
  };
}

export const getLoadbalancedProxyUrl = makeLoadbalancedList(getProxyUrls);
export const getLoadbalancedProviderApiUrl = makeLoadbalancedList(getProviderApiUrls);

type NativeFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function hasHeader(headers: HeadersInit | undefined, name: string): boolean {
  if (!headers) return false;
  if (Array.isArray(headers)) {
    return headers.some(([key]) => key.toLowerCase() === name);
  }
  if (typeof (headers as Headers).get === "function") return !!(headers as Headers).get(name);
  return Object.keys(headers).some((key) => key.toLowerCase() === name);
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

async function fetchButWithApiTokens(input: RequestInfo | URL, init?: RequestInit | undefined): Promise<Response> {
  const apiToken = await getApiToken();
  const headers = new Headers(init?.headers);
  if (apiToken) headers.set("X-Token", apiToken);
  const response = await fetch(
    input,
    init
      ? {
          ...init,
          headers,
        }
      : undefined,
  );
  const newApiToken = response.headers.get("X-Token");
  if (newApiToken) setApiToken(newApiToken);
  return response;
}

export function makeAudioVerificationFetcher(
  directFetcher: NativeFetcher | undefined = undefined,
  proxyUrlGetter: () => string = getLoadbalancedProxyUrl,
  proxyFetcher: NativeFetcher = fetchButWithApiTokens,
): NativeFetcher {
  return async (input, init) => {
    let directResponse: Response | undefined;
    let directError: unknown;
    try {
      directResponse = await (directFetcher ?? ((request, options) => fetch(request, options)))(input, init);
      const requestedRange = hasHeader(init?.headers, "range");
      if (directResponse.ok && (!requestedRange || directResponse.status === 206)) return directResponse;
    } catch (error) {
      directError = error;
    }

    const proxyUrl = proxyUrlGetter();
    // Don't send a second, nested request for an already proxied playlist
    // or fragment, and never retry a cancelled check.
    const local = typeof window !== "undefined" && new URL(requestUrl(input), window.location.href);
    if (!proxyUrl || init?.signal?.aborted || (local && local.origin === window.location.origin && local.searchParams.has("destination"))) {
      if (directResponse) return directResponse;
      throw directError ?? new Error("Could not inspect stream audio metadata");
    }

    try {
      const proxiedUrl = new URL(proxyUrl);
      proxiedUrl.searchParams.set("destination", requestUrl(input));
      if (local && local.pathname.toLowerCase().endsWith(".m3u8")) proxiedUrl.searchParams.set("rewrite", "m3u8");
      const proxyResponse = await proxyFetcher(proxiedUrl.toString(), init);
      if (proxyResponse.ok) {
        void directResponse?.body?.cancel().catch(() => undefined);
        return proxyResponse;
      }
    } catch {
      // Preserve the direct response/error if the configured proxy is unavailable.
    }

    if (directResponse) return directResponse;
    throw directError ?? new Error("Could not inspect stream audio metadata");
  };
}

const PROXY_TIMEOUT_MS = 12_000;

const proxyRequestHeaders: Record<string, string> = {
  cookie: "X-Cookie",
  referer: "X-Referer",
  origin: "X-Origin",
  "user-agent": "X-User-Agent",
  "x-real-ip": "X-X-Real-Ip",
};

// Headers the proxy server maps straight through; anything else has to travel
// as an encoded `headers` payload or the server would drop it.
const serverForwardedHeaders = new Set([
  "range",
  "x-token",
  "content-type",
  "accept",
  "authorization",
  "x-cookie",
  "x-referer",
  "x-origin",
  "x-user-agent",
  "x-x-real-ip",
  "x-playback-environment",
  "x-wp-nonce",
  "x-vumeto-session",
  "x-csrf-token",
  "x-requested-with",
  "x-stream-ticket",
  "referer",
  "origin",
  "user-agent",
  "x-real-ip",
]);

function encodeProxyHeaderPayload(headers: Record<string, string>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(headers));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const proxyResponseHeaders: Record<string, string> = {
  "x-set-cookie": "Set-Cookie",
};

function proxyDestination(url: string, ops?: any): string {
  const baseUrl = typeof ops?.baseUrl === "string" ? ops.baseUrl : "";
  let left = baseUrl;
  if (left.length > 0 && !left.endsWith("/")) left += "/";
  const right = url.startsWith("/") ? url.slice(1) : url;
  const parsed = new URL(left + right);
  for (const [key, value] of Object.entries(ops?.query ?? {})) parsed.searchParams.set(key, String(value));
  return parsed.toString();
}

function isBinaryBody(body: unknown): body is BodyInit {
  if (typeof ArrayBuffer !== "undefined" && (body instanceof ArrayBuffer || ArrayBuffer.isView(body))) return true;
  return typeof Blob !== "undefined" && body instanceof Blob;
}

function serializeProxyBody(body: unknown): { body?: BodyInit; headers: Record<string, string> } {
  if (body === undefined) return { headers: {} };
  if (typeof body === "string" || body instanceof URLSearchParams || body instanceof FormData) {
    return { body: body as BodyInit, headers: {} };
  }
  if (isBinaryBody(body)) {
    return { body, headers: { "Content-Type": "application/octet-stream" } };
  }
  return { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } };
}

/**
 * Same wire format as the bundled simple proxy fetcher, but with a 30s timeout
 * instead of 7s — hosted functions (Netlify cold starts, slow upstreams) blow
 * past 7s and every source looks dead.
 */
export function makeSlowProxyFetcher(proxyUrl: string, nativeFetch: NativeFetcher): Fetcher {
  const proxied = (async (url: string, ops?: any) => {
    const options = ops ?? {};
    const destination = proxyDestination(url, options);
    const proxy = new URL(proxyUrl);
    proxy.searchParams.set("destination", destination);

    const headers: Record<string, string> = {};
    const customHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      const lowered = key.toLowerCase();
      const mapped = proxyRequestHeaders[lowered] ?? key;
      headers[mapped] = value as string;
      if (!serverForwardedHeaders.has(lowered) && !(lowered in proxyRequestHeaders)) {
        customHeaders[lowered] = String(value);
      }
    }
    if (Object.keys(customHeaders).length > 0) {
      proxy.searchParams.set("headers", encodeProxyHeaderPayload(customHeaders));
    }

    const serialized = serializeProxyBody(options.body);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
    try {
      const response = await nativeFetch(proxy.toString(), {
        method: options.method ?? "GET",
        headers: { ...serialized.headers, ...headers },
        body: serialized.body,
        credentials: options.credentials,
        signal: controller.signal,
      });

      const contentType = response.headers.get("content-type") ?? "";
      const body = contentType.includes("application/json") ? await response.json() : await response.text();

      const finalHeaders = new Headers();
      for (const name of options.readHeaders ?? []) {
        const lowered = name.toLowerCase();
        const value = response.headers.get(proxyResponseHeaders[lowered] ?? lowered);
        if (value) finalHeaders.set(lowered, value);
      }

      return {
        body,
        statusCode: response.status,
        headers: finalHeaders,
        finalUrl: response.headers.get("x-final-destination") ?? response.url,
      };
    } catch (error) {
      if ((error as Error)?.name === "AbortError") {
        throw new Error(`Fetch request to ${proxyUrl} timed out after ${PROXY_TIMEOUT_MS}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }) as Fetcher;
  return proxied;
}

// Upstreams that answer Netlify's egress with a 403 (or a session token tied
// to another edge IP). A reader relay with its own stable address fetches them
// instead while the app runs on Netlify.
const NETLIFY_BLOCKED_HOSTS = new Set(["lmscript.xyz", "ww1.vidspeed.sbs"]);
const READER_RELAY_BASE = "https://r.jina.ai/";
const READER_RELAY_TIMEOUT_MS = 15000;
const RELAY_CACHE_TTL_MS = 5 * 60_000;
const RELAY_COOLDOWN_MS = 45_000;
const RELAY_MAX_INFLIGHT = 2;

function isNetlifyHosted(): boolean {
  try {
    return /(^|\.)netlify\.(app|com)$/.test(window.location.hostname);
  } catch {
    return false;
  }
}

const relayCache = new Map<string, { expiresAt: number; value: Awaited<ReturnType<Fetcher>> }>();
let relayBlockedUntil = 0;
let relayInFlight = 0;

async function relayThroughReader(destination: string, nativeFetch: NativeFetcher): Promise<Awaited<ReturnType<Fetcher>> | null> {
  const cached = relayCache.get(destination);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  // r.jina.ai rate limits hard when hammered; once it refuses, leave it alone
  // for a while instead of turning every other request into a 429.
  if (Date.now() < relayBlockedUntil || relayInFlight >= RELAY_MAX_INFLIGHT) return null;
  relayInFlight += 1;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READER_RELAY_TIMEOUT_MS);
  try {
    const response = await nativeFetch(`${READER_RELAY_BASE}${destination}`, { signal: controller.signal });
    if (response.status === 429 || response.status >= 500) {
      relayBlockedUntil = Date.now() + RELAY_COOLDOWN_MS;
      return null;
    }
    const text = await response.text();
    let value: Awaited<ReturnType<Fetcher>> | null = null;
    const marker = "Markdown Content:";
    const index = text.indexOf(marker);
    if (index >= 0) {
      value = {
        body: text.slice(index + marker.length).replace(/^\s+/, ""),
        statusCode: 200,
        headers: new Headers(),
        finalUrl: destination,
      };
    } else if (response.ok && /^\s*[[{]/.test(text)) {
      // A relay that already returns the raw payload (JSON) needs no trimming.
      value = { body: text, statusCode: 200, headers: new Headers(), finalUrl: destination };
    }
    if (value) {
      relayCache.set(destination, { expiresAt: Date.now() + RELAY_CACHE_TTL_MS, value });
      if (relayCache.size > 200) {
        const oldest = relayCache.keys().next().value;
        if (oldest) relayCache.delete(oldest);
      }
    }
    return value;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    relayInFlight -= 1;
  }
}

// Sticks to the proxy that last answered so Netlify's edge function keeps
// serving requests instead of bouncing between the edge and the slower Node
// function (upstreams with IP-bound sessions notice the switch).
let preferredProxyIndex = 0;

export function makeLoadBalancedSimpleProxyFetcher() {
  const fetcher: Fetcher = async (a, b) => {
    const destination = proxyDestination(String(a), b);
    let host = "";
    try {
      host = new URL(destination).hostname.toLowerCase();
    } catch {
      host = "";
    }
    const ops = (b ?? {}) as { method?: string };
    const method = ops.method ?? "GET";
    const canRelay = isNetlifyHosted() && method === "GET" && host.length > 0;
    const relayFirst = canRelay && NETLIFY_BLOCKED_HOSTS.has(host);
    if (relayFirst) {
      const relayed = await relayThroughReader(destination, fetchButWithApiTokens);
      if (relayed) return relayed;
    }

    const proxyUrls = getProxyUrls();
    let result: Awaited<ReturnType<Fetcher>> | undefined;
    let failure: unknown;
    if (proxyUrls.length > 0) {
      const start = Math.min(Math.max(preferredProxyIndex, 0), proxyUrls.length - 1);
      let lastError: unknown;
      for (let offset = 0; offset < proxyUrls.length; offset += 1) {
        const index = (start + offset) % proxyUrls.length;
        const proxyUrl = proxyUrls[index];
        if (!proxyUrl) continue;
        try {
          const attempt = await makeSlowProxyFetcher(proxyUrl, fetchButWithApiTokens)(a, b);
          result = attempt;
          const retryWorthy =
            attempt.statusCode === 403 ||
            attempt.statusCode === 408 ||
            attempt.statusCode === 429 ||
            attempt.statusCode >= 500;
          if (!retryWorthy) {
            preferredProxyIndex = index;
            return attempt;
          }
        } catch (error) {
          lastError = error;
        }
      }
      failure = lastError;
    } else {
      failure = new Error("No proxy available");
    }

    // A block from the proxy network (403) or a failed proxy call is retried
    // through the relay, which fetches the upstream from its own address.
    if (canRelay && !relayFirst && (!result || result.statusCode === 403 || result.statusCode >= 500)) {
      const relayed = await relayThroughReader(destination, fetchButWithApiTokens);
      if (relayed) return relayed;
    }
    if (result) return result;
    throw failure ?? new Error("No proxy available");
  };
  return fetcher;
}

export function makeFallbackFetcher(
  directFetcher: Fetcher = makeStandardFetcher(fetch),
  proxyFetcher: Fetcher = makeLoadBalancedSimpleProxyFetcher(),
): Fetcher {
  return async (url, options) => {
    try {
      return await directFetcher(url, options);
    } catch (directError) {
      try {
        return await proxyFetcher(url, options);
      } catch {
        throw directError;
      }
    }
  };
}

function makeFinalHeaders(readHeaders: string[], headers: Record<string, string>): Headers {
  const lowercasedHeaders = readHeaders.map((v) => v.toLowerCase());
  return new Headers(Object.entries(headers).filter((entry) => lowercasedHeaders.includes(entry[0].toLowerCase())));
}

export function makeExtensionFetcher() {
  const fetcher: Fetcher = async (url, ops) => {
    const result = await sendExtensionRequest<any>({
      url,
      ...ops,
      body: convertBodyToObject(ops.body),
      bodyType: getBodyTypeFromBody(ops.body),
    });
    if (!result?.success) throw new Error(`extension error: ${result?.error}`);
    const res = result.response;
    return {
      body: res.body,
      finalUrl: res.finalUrl,
      statusCode: res.statusCode,
      headers: makeFinalHeaders(ops.readHeaders, res.headers),
    };
  };
  return fetcher;
}
