// Watch party rooms for Netlify hosting. The Docker build serves the same API
// from server.mjs; here the rooms live in Netlify Blobs so every function
// instance sees the same state. Updates stream over a short SSE response and
// the browser's EventSource reconnects on its own after each window.
import { getStore } from "@netlify/blobs";
import { randomBytes } from "node:crypto";

const ROOM_LIFETIME_MS = 6 * 60 * 60 * 1000;
const MEMBER_TIMEOUT_MS = 45 * 1000;
const MEMBER_REFRESH_MS = 8000;
const STREAM_WINDOW_MS = 7000;
const STREAM_POLL_MS = 500;
const STORE_NAME = "papi-tv-watch-party";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const store = () => getStore({ name: STORE_NAME, consistency: "strong" });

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

function cleanState(value) {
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

function activeMembers(room) {
  const now = Date.now();
  const members = {};
  Object.entries(room.members || {}).forEach(([participantId, seenAt]) => {
    if (typeof seenAt === "number" && now - seenAt < MEMBER_TIMEOUT_MS) members[participantId] = seenAt;
  });
  return members;
}

function snapshot(room) {
  return { state: room.state, participants: Object.keys(activeMembers(room)).length, hostId: room.hostId };
}

async function readRoom(id) {
  const room = await store().get(`room:${id}`, { type: "json" });
  if (!room) return null;
  if (Date.now() - (room.lastActivity || 0) > ROOM_LIFETIME_MS) {
    await store().delete(`room:${id}`);
    return null;
  }
  return room;
}

async function writeRoom(room) {
  room.lastActivity = Date.now();
  await store().setJSON(`room:${room.id}`, room);
}

function roomRoute(pathname) {
  for (const prefix of ["/api/watch-party", "/.netlify/functions/watch-party"]) {
    if (pathname === prefix) return "";
    if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length + 1);
  }
  return null;
}

async function streamEvents(id, room, participantId) {
  const encoder = new TextEncoder();
  room.members = activeMembers(room);
  room.members[participantId] = Date.now();
  await writeRoom(room);

  let mySeenAt = Date.now();
  const startedAt = Date.now();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event, value) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`));
        } catch {
          // the stream is already closed
        }
      };

      let lastState = JSON.stringify(room.state);
      let lastParticipants = Object.keys(room.members).length;
      send("snapshot", { state: room.state, participants: lastParticipants, hostId: room.hostId });

      try {
        while (Date.now() - startedAt < STREAM_WINDOW_MS) {
          await new Promise((resolve) => setTimeout(resolve, STREAM_POLL_MS));
          const current = await readRoom(id);
          if (!current) {
            send("ended", {});
            break;
          }
          current.members = activeMembers(current);
          // Refresh this viewer's presence now and then: rewriting the whole
          // room on every poll could overwrite a playback state the host
          // posted at the same moment.
          if (Date.now() - mySeenAt >= MEMBER_REFRESH_MS) {
            current.members[participantId] = Date.now();
            mySeenAt = Date.now();
            await writeRoom(current);
          }

          const stateJson = JSON.stringify(current.state);
          const participants = Object.keys(current.members).length;
          if (stateJson !== lastState) {
            lastState = stateJson;
            send("sync", { state: current.state, participants, hostId: current.hostId });
          }
          if (participants !== lastParticipants) {
            lastParticipants = participants;
            send("participants", { participants });
          }
        }
      } catch {
        // end the stream; EventSource reconnects by itself
      }
      try {
        controller.close();
      } catch {
        // already closed
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}

export default async (req) => {
  const url = new URL(req.url);
  const route = roomRoute(url.pathname);
  if (route === null) return json({ error: "not found" }, 404);

  try {
    if (req.method === "POST" && route === "") {
      const body = await req.json().catch(() => null);
      if (!body || !validParticipantId(body.participantId)) return json({ error: "invalid participant" }, 400);
      const state = cleanState(body.state);
      const id = randomBytes(4).toString("hex");
      const room = {
        id,
        hostId: body.participantId,
        state,
        members: { [body.participantId]: Date.now() },
        lastActivity: Date.now(),
      };
      await writeRoom(room);
      return json({ id, ...snapshot(room) }, 201);
    }

    const match = route.match(/^([a-f0-9]{8})\/(join|state|leave|events)$/i);
    if (!match) return json({ error: "watch party not found" }, 404);
    const id = match[1].toLowerCase();
    const action = match[2].toLowerCase();
    const room = await readRoom(id);
    if (!room) return json({ error: "watch party not found" }, 404);
    room.members = activeMembers(room);

    if (req.method === "POST") {
      const body = await req.json().catch(() => null);
      if (!body || !validParticipantId(body.participantId)) return json({ error: "invalid participant" }, 400);

      if (action === "join") {
        room.members[body.participantId] = Date.now();
        await writeRoom(room);
        return json({ id, ...snapshot(room) });
      }

      if (action === "state") {
        if (body.participantId !== room.hostId) return json({ error: "only the host can control playback" }, 403);
        room.state = cleanState(body.state);
        room.members[body.participantId] = Date.now();
        await writeRoom(room);
        return json({ ok: true });
      }

      if (action === "leave") {
        if (body.participantId === room.hostId) {
          await store().delete(`room:${id}`);
          return json({ ok: true });
        }
        delete room.members[body.participantId];
        await writeRoom(room);
        return json({ ok: true });
      }
    }

    if (req.method === "GET" && action === "events") {
      const participantId = url.searchParams.get("participantId");
      if (!validParticipantId(participantId)) return json({ error: "invalid participant" }, 400);
      return streamEvents(id, room, participantId);
    }

    return json({ error: "method not allowed" }, 405);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "invalid request" }, 400);
  }
};
