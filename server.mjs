import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path"
import { Readable } from "node:stream";

import { rewriteHlsManifest } from "./server/hlsProxy.mjs";
import {
  DEFAULT_OWNER_KEY,
  cleanFeedbackSubmission,
  createFileFeedbackStore,
  isOwnerKey,
  sanitizeFeedbackList,
} from "./server/feedback.mjs";
import { bytesToBase64 } from "./server/proxyPayload.mjs";
import {
  applyProxyQueryHeaders,
  mapProxyRequestHeaders,
  mapProxyResponseHeaders,
  unwrapProxyDestination,
} from "./server/proxyHeaders.mjs";
import { MAX_TRANSCRIBE_BYTES, cleanLanguage, transcribeWithDeepgram } from "./server/transcribe.mjs";

const ROOT = resolve("dist");
const PORT = Number(process.env.PORT || 8080);

// The build download, the deploy page and the feedback inbox are for the owner
// only. They are served when the request carries the owner key ("?key=...");
// everyone else gets a 404 or 401. The key can be changed with the OWNER_KEY
// environment variable.
const OWNER_KEY = process.env.OWNER_KEY || DEFAULT_OWNER_KEY;
const OWNER_ONLY_PATHS = new Set(["/papi-tv-netlify.zip", "/zip.html", "/download.html"]);

function isOwnerRequest(url) {
  return isOwnerKey(url.searchParams.get("key") || "", OWNER_KEY);
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
  "access-control-allow-headers": "*",
  "access-control-expose-headers": "*",
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".zip": "application/zip",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function contentType(filePath) {
  return MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

const feedbackFile = process.env.FEEDBACK_FILE || join(process.cwd(), "data", "feedback.json");
const feedbackStore = createFileFeedbackStore(feedbackFile);
const feedbackRate = new Map();
const FEEDBACK_RATE_WINDOW_MS = 10 * 60 * 1000;
const FEEDBACK_RATE_MAX = 25;

function feedbackRateAllowed(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = forwarded || req.socket?.remoteAddress || "unknown";
  const now = Date.now();
  const bucket = feedbackRate.get(ip);
  if (!bucket || now - bucket.start > FEEDBACK_RATE_WINDOW_MS) {
    if (feedbackRate.size > 1000) {
      for (const [key, value] of feedbackRate) {
        if (now - value.start > FEEDBACK_RATE_WINDOW_MS) feedbackRate.delete(key);
      }
    }
    feedbackRate.set(ip, { start: now, count: 1 });
    return true;
  }
  if (bucket.count >= FEEDBACK_RATE_MAX) return false;
  bucket.count += 1;
  return true;
}

function feedbackOwnerKey(req, url) {
  const header = req.headers["x-owner-key"];
  const value = typeof header === "string" ? header : url.searchParams.get("key") || "";
  return isOwnerKey(value, OWNER_KEY) ? value : null;
}

async function handleFeedback(req, res, url) {
  if (url.pathname === "/api/feedback") {
    if (req.method === "POST") {
      if (!feedbackRateAllowed(req)) return sendJson(res, 429, { error: "Too many messages in a short time. Try again soon." });
      const body = await readJson(req);
      const clean = cleanFeedbackSubmission(body);
      const entry = { id: randomBytes(6).toString("hex"), ...clean, createdAt: Date.now() };
      await feedbackStore.add(entry);
      return sendJson(res, 201, { ok: true, id: entry.id });
    }
    if (req.method === "GET") {
      if (!feedbackOwnerKey(req, url)) return sendJson(res, 401, { error: "owner key required" });
      const items = sanitizeFeedbackList(await feedbackStore.list());
      return sendJson(res, 200, { items });
    }
    return sendJson(res, 405, { error: "method not allowed" });
  }

  const match = url.pathname.match(/^\/api\/feedback\/([A-Za-z0-9_-]{1,64})$/);
  if (!match) return sendJson(res, 404, { error: "not found" });
  if (req.method !== "DELETE") return sendJson(res, 405, { error: "method not allowed" });
  if (!feedbackOwnerKey(req, url)) return sendJson(res, 401, { error: "owner key required" });
  const removed = await feedbackStore.remove(match[1]);
  if (!removed) return sendJson(res, 404, { error: "feedback not found" });
  return sendJson(res, 200, { ok: true });
}

const watchParties = new Map();
const watchPartyLifetimeMs = 6 * 60 * 60 * 1000;

function sendJson(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

async function readJson(req, maxLength = 16_384) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > maxLength) throw new Error("request too large");
  }
  return body ? JSON.parse(body) : {};
}

async function readBinary(req, maxLength) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxLength) throw new Error("request too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function handleTranscribe(req, res, url) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
  const apiKey = String(process.env.DEEPGRAM_API_KEY || "").trim();
  if (!apiKey) return sendJson(res, 503, { error: "Transcription is not configured." });

  let audio;
  try {
    audio = await readBinary(req, MAX_TRANSCRIBE_BYTES);
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid request";
    return sendJson(res, message === "request too large" ? 413 : 400, { error: message });
  }
  if (audio.length === 0) return sendJson(res, 400, { error: "missing audio" });

  try {
    const words = await transcribeWithDeepgram({
      apiKey,
      audio,
      language: cleanLanguage(url.searchParams.get("language")),
      contentType: String(req.headers["content-type"] || "audio/wav"),
    });
    return sendJson(res, 200, { words });
  } catch (error) {
    const status = error?.code === "rate_limited" ? 429 : 500;
    return sendJson(res, status, {
      error: error instanceof Error ? error.message : "Transcription failed",
    });
  }
}

function validParticipantId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,100}$/.test(value);
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.slice(0, maxLength) : undefined;
}

function cleanPartySubtitles(value) {
  if (!value || typeof value !== "object") return null;
  const delay = Number(value.delay);
  const subtitles = {
    enabled: value.enabled === true,
    delay: Number.isFinite(delay) ? Math.max(-3600, Math.min(3600, delay)) : 0,
    autoDelay: value.autoDelay === true,
    overrideCasing: value.overrideCasing === true,
  };
  const captionId = cleanText(value.captionId, 160);
  const language = cleanText(value.language, 48);
  const label = cleanText(value.label, 120);
  const url = cleanText(value.url, 2048);
  const srtData = cleanText(value.srtData, 300_000);
  if (captionId) subtitles.captionId = captionId;
  if (language) subtitles.language = language;
  if (label) subtitles.label = label;
  if (url) subtitles.url = url;
  if (srtData) subtitles.srtData = srtData;
  return subtitles;
}

function cleanPartyAudioTrack(value) {
  if (!value || typeof value !== "object") return null;
  const track = {};
  const id = cleanText(value.id, 160);
  const language = cleanText(value.language, 48);
  const label = cleanText(value.label, 120);
  if (id) track.id = id;
  if (language) track.language = language;
  if (label) track.label = label;
  return Object.keys(track).length > 0 ? track : null;
}

function cleanPartyState(value) {
  const mediaPath = typeof value?.mediaPath === "string" ? value.mediaPath : "";
  if (!mediaPath.startsWith("/media/") || mediaPath.includes("..") || mediaPath.includes("\\") || mediaPath.includes("?") || mediaPath.includes("#")) {
    throw new Error("invalid media path");
  }
  const time = Number(value?.time);
  if (!Number.isFinite(time)) throw new Error("invalid playback position");
  const playbackRate = Number(value?.playbackRate);
  return {
    mediaPath,
    time: Math.max(0, Math.min(time, 172_800)),
    playing: value?.playing === true,
    playbackRate: Number.isFinite(playbackRate) ? Math.max(0.25, Math.min(4, playbackRate)) : 1,
    subtitles: cleanPartySubtitles(value?.subtitles),
    audioTrack: cleanPartyAudioTrack(value?.audioTrack),
    updatedAt: Date.now(),
  };
}

function partySnapshot(room) {
  return { state: room.state, participants: room.members.size, hostId: room.hostId };
}

function sendPartyEvent(response, event, value) {
  if (response.writableEnded || response.destroyed) return;
  try {
    response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
  } catch {
    // The client can reconnect if its stream is interrupted.
  }
}

function broadcastPartyEvent(room, event, value) {
  for (const connections of room.clients.values()) {
    for (const response of connections) sendPartyEvent(response, event, value);
  }
}

function endWatchParty(room) {
  broadcastPartyEvent(room, "ended", {});
  for (const connections of room.clients.values()) {
    for (const response of connections) response.end();
  }
  watchParties.delete(room.id);
}

function addPartyMember(room, participantId) {
  const existing = room.members.get(participantId);
  if (existing?.removeTimer) clearTimeout(existing.removeTimer);
  room.members.set(participantId, { removeTimer: null });
  room.lastActivity = Date.now();
}

function handlePartyDisconnect(room, participantId, response) {
  const connections = room.clients.get(participantId);
  connections?.delete(response);
  if (connections?.size === 0) room.clients.delete(participantId);
  if (room.clients.has(participantId)) return;

  const member = room.members.get(participantId);
  if (!member) return;
  member.removeTimer = setTimeout(() => {
    if (room.clients.has(participantId) || watchParties.get(room.id) !== room) return;
    room.members.delete(participantId);
    broadcastPartyEvent(room, "participants", { participants: room.members.size });
  }, 20_000);
}

async function handleWatchParty(req, res, url) {
  try {
    if (req.method === "POST" && url.pathname === "/api/watch-party") {
      const body = await readJson(req, 400_000);
      if (!validParticipantId(body.participantId)) return sendJson(res, 400, { error: "invalid participant" });
      const state = cleanPartyState(body.state);
      const id = randomBytes(4).toString("hex");
      const room = {
        id,
        hostId: body.participantId,
        state,
        members: new Map(),
        clients: new Map(),
        lastActivity: Date.now(),
      };
      addPartyMember(room, body.participantId);
      watchParties.set(id, room);
      return sendJson(res, 201, { id, ...partySnapshot(room) });
    }

    const match = url.pathname.match(/^\/api\/watch-party\/([a-f0-9]{8})\/(join|state|leave|events)$/i);
    if (!match) return sendJson(res, 404, { error: "watch party not found" });
    const [, rawId, action] = match;
    const room = watchParties.get(rawId.toLowerCase());
    if (!room || Date.now() - room.lastActivity > watchPartyLifetimeMs) {
      if (room) endWatchParty(room);
      return sendJson(res, 404, { error: "watch party not found" });
    }

    if (action === "events" && req.method === "GET") {
      const participantId = url.searchParams.get("participantId");
      if (!validParticipantId(participantId)) return sendJson(res, 400, { error: "invalid participant" });
      addPartyMember(room, participantId);
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.flushHeaders?.();
      const connections = room.clients.get(participantId) ?? new Set();
      connections.add(res);
      room.clients.set(participantId, connections);
      sendPartyEvent(res, "snapshot", partySnapshot(room));
      broadcastPartyEvent(room, "participants", { participants: room.members.size });
      res.on("close", () => handlePartyDisconnect(room, participantId, res));
      return;
    }

    if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
    const body = await readJson(req, 400_000);
    if (!validParticipantId(body.participantId)) return sendJson(res, 400, { error: "invalid participant" });

    if (action === "join") {
      addPartyMember(room, body.participantId);
      broadcastPartyEvent(room, "participants", { participants: room.members.size });
      return sendJson(res, 200, { id: room.id, ...partySnapshot(room) });
    }

    if (action === "state") {
      if (body.participantId !== room.hostId) return sendJson(res, 403, { error: "only the host can control playback" });
      room.state = cleanPartyState(body.state);
      room.lastActivity = Date.now();
      broadcastPartyEvent(room, "sync", partySnapshot(room));
      return sendJson(res, 200, { ok: true });
    }

    if (action === "leave") {
      const member = room.members.get(body.participantId);
      if (member?.removeTimer) clearTimeout(member.removeTimer);
      if (body.participantId === room.hostId) {
        sendJson(res, 200, { ok: true });
        endWatchParty(room);
        return;
      }
      room.members.delete(body.participantId);
      broadcastPartyEvent(room, "participants", { participants: room.members.size });
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 404, { error: "watch party not found" });
  } catch (error) {
    return sendJson(res, 400, { error: error instanceof Error ? error.message : "invalid request" });
  }
}

setInterval(() => {
  const now = Date.now();
  for (const room of watchParties.values()) {
    if (room.clients.size === 0 && now - room.lastActivity > watchPartyLifetimeMs) {
      watchParties.delete(room.id);
      continue;
    }
    if (room.clients.size > 0) {
      room.lastActivity = now;
      for (const connections of room.clients.values()) {
        for (const response of connections) response.write(": keep-alive\n\n");
      }
    }
  }
}, 25_000);

async function handleProxy(req, res, url) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    res.end();
    return;
  }

  if (url.searchParams.get("health") === "1") {
    res.writeHead(200, {
      ...CORS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify({ ok: true, service: "papi-tv-proxy" }));
    return;
  }

  const rawDestination = url.searchParams.get("destination");
  if (!rawDestination) {
    res.writeHead(400, { ...CORS, "content-type": "text/plain" });
    res.end("missing destination");
    return;
  }

  const requestHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  const unwrapped = unwrapProxyDestination(rawDestination, requestHost);
  const dest = unwrapped.destination;
  const queryParams = new URLSearchParams(url.searchParams);
  if (unwrapped.query) {
    for (const key of ["referer", "origin", "user-agent", "cookie", "rewrite", "b64"]) {
      const value = unwrapped.query.get(key);
      if (value && !queryParams.get(key)) queryParams.set(key, value);
    }
  }

  const headers = applyProxyQueryHeaders(mapProxyRequestHeaders(req.headers), queryParams);
  if (!headers["user-agent"]) {
    headers["user-agent"] =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";
  }
  if (!headers.accept) headers.accept = "*/*";
  if (!headers["accept-language"]) headers["accept-language"] = "en-US,en;q=0.9";

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    // Buffer the request body so the upstream gets an exact Content-Length (some
    // APIs reject chunked uploads, e.g. Nexa's binary playlist envelope).
    let body;
    if (hasBody) {
      const chunks = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      body = Buffer.concat(chunks);
    }
    const upstream = await fetch(dest, {
      method: req.method,
      headers,
      body,
      redirect: "follow",
      signal: controller.signal,
    });

    const outHeaders = { ...CORS, ...mapProxyResponseHeaders(upstream.headers, upstream.url) };
    if (queryParams.get("b64") === "1" && upstream.ok) {
      const encoded = bytesToBase64(new Uint8Array(await upstream.arrayBuffer()));
      outHeaders["content-type"] = "text/plain; charset=utf-8";
      outHeaders["content-length"] = String(Buffer.byteLength(encoded));
      res.writeHead(upstream.status, outHeaders);
      res.end(encoded);
      return;
    }
    const contentTypeHeader = String(upstream.headers.get("content-type") || "").toLowerCase();
    const isHlsRewrite = queryParams.get("rewrite") === "m3u8";
    const destinationPath = dest.split("?")[0].toLowerCase();
    const isHlsDestination =
      contentTypeHeader.includes("mpegurl") ||
      destinationPath.endsWith(".m3u8") ||
      destinationPath.endsWith(".m3u") ||
      destinationPath.endsWith(".txt");
    if (isHlsRewrite && upstream.ok && isHlsDestination) {
      const manifest = await upstream.text();
      const forwardedProto = String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim() || "https";
      const proxyBase = `${forwardedProto}://${requestHost || "localhost"}`;
      const referer = queryParams.get("referer") || headers.referer || "";
      const origin = queryParams.get("origin") || headers.origin || "";
      const cookie = queryParams.get("cookie") || headers.cookie || "";
      const userAgent = queryParams.get("user-agent") || headers["user-agent"] || "";
      const rewritten = rewriteHlsManifest(manifest, upstream.url, proxyBase, referer, origin, cookie, undefined, userAgent);
      outHeaders["content-type"] = "application/vnd.apple.mpegurl; charset=utf-8";
      outHeaders["content-length"] = String(Buffer.byteLength(rewritten));
      res.writeHead(upstream.status, outHeaders);
      res.end(rewritten);
      return;
    }

    res.writeHead(upstream.status, outHeaders);

    if (!upstream.body || req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = Readable.fromWeb(upstream.body);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  } catch {
    if (!res.headersSent) res.writeHead(502, { ...CORS, "content-type": "text/plain" });
    res.end("proxy error");
  }
}

function sendFile(res, filePath, method) {
  const stats = statSync(filePath);
  const headers = {
    ...CORS,
    "content-type": contentType(filePath),
    "content-length": stats.size,
  };
  if (extname(filePath) === ".zip") {
    headers["content-disposition"] = `attachment; filename="${basename(filePath)}"`;
  }
  res.writeHead(200, headers);
  if (method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
}

function handleStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = pathname;
  }

  const filePath = resolve(join(ROOT, decoded));
  const insideRoot = filePath === ROOT || filePath.startsWith(ROOT + sep);

  if (insideRoot) {
    try {
      if (statSync(filePath).isFile()) {
        sendFile(res, filePath, req.method);
        return;
      }
    } catch {
      // fall through to SPA fallback
    }
  }

  // missing asset files should 404, routes fall back to index.html
  if (extname(decoded)) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }

  sendFile(res, join(ROOT, "index.html"), req.method);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  if (url.pathname === "/proxy" || url.pathname === "/stream.m3u8" || url.pathname === "/stream.mp4") {
    handleProxy(req, res, url).catch(() => {
      if (!res.headersSent) res.writeHead(502, CORS);
      res.end();
    });
    return;
  }

  // Speech-to-text for subtitle sync; needs DEEPGRAM_API_KEY at runtime.
  if (url.pathname === "/api/transcribe") {
    handleTranscribe(req, res, url).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: "transcription service error" });
      else res.end();
    });
    return;
  }

  if (url.pathname === "/api/watch-party" || url.pathname.startsWith("/api/watch-party/")) {
    handleWatchParty(req, res, url).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: "watch party service error" });
      else res.end();
    });
    return;
  }

  if (url.pathname === "/api/feedback" || url.pathname.startsWith("/api/feedback/")) {
    handleFeedback(req, res, url).catch((error) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      const message = error instanceof Error ? error.message : "invalid request";
      sendJson(res, message === "request too large" ? 413 : 400, { error: message });
    });
    return;
  }

  if (url.pathname === "/api/owner") {
    sendJson(res, 200, { ok: isOwnerRequest(url) });
    return;
  }

  if (OWNER_ONLY_PATHS.has(url.pathname) && !isOwnerRequest(url)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    res.end("not found");
    return;
  }

  handleStatic(req, res, url.pathname);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Papi TV listening on 0.0.0.0:${PORT}`);
});
