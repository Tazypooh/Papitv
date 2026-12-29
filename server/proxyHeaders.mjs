const proxyRequestHeaders = [
  ["range", "range"],
  ["x-token", "x-token"],
  ["content-type", "content-type"],
  ["accept", "accept"],
  ["authorization", "authorization"],
  ["x-cookie", "cookie"],
  ["x-referer", "referer"],
  ["x-origin", "origin"],
  ["x-user-agent", "user-agent"],
  ["x-x-real-ip", "x-real-ip"],
  ["x-playback-environment", "x-playback-environment"],
  ["x-wp-nonce", "x-wp-nonce"],
  ["x-vumeto-session", "x-vumeto-session"],
  ["x-csrf-token", "x-csrf-token"],
  ["x-requested-with", "x-requested-with"],
  ["x-stream-ticket", "x-stream-ticket"],
  ["referer", "referer"],
  ["origin", "origin"],
  ["user-agent", "user-agent"],
  ["x-real-ip", "x-real-ip"],
];

function getHeader(headers, name) {
  const value = typeof headers?.get === "function" ? headers.get(name) : headers?.[name];
  if (Array.isArray(value)) return value.join(", ");
  return value;
}

export function mapProxyRequestHeaders(headers) {
  const output = {};
  for (const [source, destination] of proxyRequestHeaders) {
    const value = getHeader(headers, source);
    if (value && (!output[destination] || source.startsWith("x-"))) output[destination] = value;
  }
  return output;
}

const blockedProxyHeaders = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "keep-alive",
  "proxy-connection",
]);

function decodeProxyHeaderPayload(value) {
  if (!value) return {};
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const output = {};
    for (const [key, headerValue] of Object.entries(parsed)) {
      const name = String(key).toLowerCase();
      if (!/^[a-z0-9-]+$/.test(name) || blockedProxyHeaders.has(name)) continue;
      if (typeof headerValue !== "string" || headerValue.length > 8192) continue;
      output[name] = headerValue;
    }
    return output;
  } catch {
    return {};
  }
}

export function applyProxyQueryHeaders(headers, searchParams) {
  const output = { ...headers, ...decodeProxyHeaderPayload(searchParams.get("headers")) };
  for (const header of [
    "referer",
    "origin",
    "user-agent",
    "cookie",
    "sec-fetch-dest",
    "sec-fetch-mode",
    "sec-fetch-site",
  ]) {
    const value = searchParams.get(header);
    if (value) output[header] = value;
  }
  return output;
}

export function unwrapProxyDestination(destination, requestHost) {
  try {
    const parsed = new URL(destination);
    const innerDestination = parsed.searchParams.get("destination");
    const proxyPaths = ["/proxy", "/stream.m3u8", "/stream.mp4"];
    if (!proxyPaths.includes(parsed.pathname) || !innerDestination) return { destination, query: null };
    if (requestHost && parsed.host !== requestHost) return { destination, query: null };
    return { destination: innerDestination, query: parsed.searchParams };
  } catch {
    return { destination, query: null };
  }
}

export function mapProxyResponseHeaders(headers, finalUrl) {
  const output = {};
  const entries = typeof headers?.entries === "function" ? headers.entries() : Object.entries(headers ?? {});
  for (const [key, value] of entries) {
    const normalized = key.toLowerCase();
    if (["content-encoding", "content-length", "transfer-encoding", "connection", "set-cookie"].includes(normalized)) continue;
    output[normalized] = value;
  }
  const setCookie = getHeader(headers, "set-cookie");
  if (setCookie) output["x-set-cookie"] = setCookie;
  if (finalUrl) output["x-final-destination"] = finalUrl;
  return output;
}
