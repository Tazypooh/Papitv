import type { Stream } from "@movie-web/providers";

import { detectAudioFromBytes, parseMp4AudioTracks, verifyEnglishAudio } from "./audioVerification";
import { makeAudioVerificationFetcher } from "./fetchers";

export const STREAM_UNAVAILABLE = "stream-unavailable";
const fetchMedia = makeAudioVerificationFetcher();
const probeTimeoutMs = 8000;
const MAX_PROBE_BYTES = 1024 * 1024;
const PROBE_RANGE = "bytes=0-65535";
// MPEG-TS elementary stream types that carry sound (AAC, MP3, AC-3, E-AC-3).
const TS_AUDIO_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x1c, 0x81, 0x83, 0x84, 0x87]);
const TS_VIDEO_TYPES = new Set([0x01, 0x02, 0x10, 0x1b, 0x20, 0x24, 0x42, 0xea]);

type FetchMedia = typeof fetchMedia;

function mediaUrls(manifest: string, base: string) {
  if (!/^#EXTM3U\s/.test(manifest.trimStart())) return [];
  const urls: string[] = [];
  for (const line of manifest.split(/\r?\n/)) {
    const uri = line.trim();
    if (!uri || uri.startsWith("#")) continue;
    const url = new URL(uri, base);
    if (url.protocol === "https:" || url.protocol === "http:") urls.push(url.href);
    if (urls.length === 2) break;
  }
  return urls;
}

function bytesLookLikeError(bytes: Uint8Array): boolean {
  const prefix = new TextDecoder().decode(bytes.subarray(0, 96)).trimStart();
  if (/^(?:<!doctype|<html|<\?xml|\{\s*"|#EXTM3U|not found|forbidden|access denied|removed|wrong hash)/i.test(prefix)) return true;
  const head = bytes.subarray(0, 12);
  const ascii = (start: number, length: number) => String.fromCharCode(...head.subarray(start, start + length));
  // Some dead upstreams hand back a placeholder image instead of video.
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return true;
  if (head[0] === 0x89 && ascii(1, 3) === "PNG") return true;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true;
  if (ascii(0, 3) === "GIF") return true;
  // A short printable response is an error message, not media data.
  return bytes.length < 96 && !/[^\x20-\x7e\r\n\t]/.test(prefix);
}

/**
 * Reads the first bytes of a media response (capped, so a server that ignores
 * Range cannot stream a whole film into the check). Returns null for error
 * pages, placeholder images and empty bodies.
 */
async function readMediaProbe(response: Response): Promise<Uint8Array | null> {
  try {
    // Many stream CDNs serve real video fragments under fake image MIME types
    // (a .jpg holding an fMP4 fragment answers image/jpeg), so only text formats
    // are rejected by content type; images are caught by their magic bytes below.
    if (!response.ok || !response.body || /html|json|xml/i.test(response.headers.get("content-type") ?? "")) return null;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < MAX_PROBE_BYTES) {
        const { done, value } = await reader.read();
        if (done || !value?.length) break;
        chunks.push(value);
        total += value.length;
      }
    } finally {
      reader.releaseLock();
    }
    if (total === 0) return null;
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytesLookLikeError(bytes) ? null : bytes;
  } finally {
    void response.body?.cancel().catch(() => undefined);
  }
}

function mp4HasAudioTrack(bytes: Uint8Array): boolean | null {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;
    while (offset + 8 <= bytes.length) {
      let size = view.getUint32(offset);
      const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
      let header = 8;
      if (size === 1) {
        if (offset + 16 > bytes.length) return null;
        size = view.getUint32(offset + 8) * 2 ** 32 + view.getUint32(offset + 12);
        header = 16;
      } else if (size === 0) {
        size = bytes.length - offset;
      }
      if (size < header) return null;
      if (type === "moov") {
        // A moov cut off by the probe window says nothing about its tracks.
        if (offset + size > bytes.length) return null;
        return parseMp4AudioTracks(bytes).length > 0;
      }
      offset += size;
    }
  } catch {
    return null;
  }
  return null;
}

function tsHasAudioTrack(bytes: Uint8Array): boolean | null {
  if (bytes.length < 188 * 2 || bytes[0] !== 0x47 || bytes[188] !== 0x47) return null;
  let pmtPid: number | null = null;
  for (let i = 0; i + 188 <= bytes.length && pmtPid === null; i += 188) {
    if (bytes[i] !== 0x47) return null;
    const pid = ((bytes[i + 1] & 0x1f) << 8) | bytes[i + 2];
    const pusi = (bytes[i + 1] & 0x40) !== 0;
    if (pid !== 0 || !pusi) continue;
    const payload = i + 4;
    const off = payload + 1 + bytes[payload];
    if (off + 12 > bytes.length || bytes[off] !== 0x00) continue;
    const sectionLength = ((bytes[off + 1] & 0x0f) << 8) | bytes[off + 2];
    const end = Math.min(bytes.length, off + 3 + sectionLength - 4);
    for (let p = off + 8; p + 4 <= end; p += 4) {
      const program = (bytes[p] << 8) | bytes[p + 1];
      if (program === 0) continue;
      pmtPid = ((bytes[p + 2] & 0x1f) << 8) | bytes[p + 3];
      break;
    }
  }
  if (pmtPid === null) return null;
  for (let i = 0; i + 188 <= bytes.length; i += 188) {
    if (bytes[i] !== 0x47) return null;
    const pid = ((bytes[i + 1] & 0x1f) << 8) | bytes[i + 2];
    const pusi = (bytes[i + 1] & 0x40) !== 0;
    if (pid !== pmtPid || !pusi) continue;
    const payload = i + 4;
    const off = payload + 1 + bytes[payload];
    if (off + 12 > bytes.length || bytes[off] !== 0x02) continue;
    const sectionLength = ((bytes[off + 1] & 0x0f) << 8) | bytes[off + 2];
    const programInfoLength = ((bytes[off + 10] & 0x0f) << 8) | bytes[off + 11];
    const end = Math.min(bytes.length, off + 3 + sectionLength - 4);
    let hasAudio = false;
    let hasVideo = false;
    for (let p = off + 12 + programInfoLength; p + 5 <= end; ) {
      const streamType = bytes[p];
      const infoLength = ((bytes[p + 3] & 0x0f) << 8) | bytes[p + 4];
      if (TS_AUDIO_TYPES.has(streamType)) hasAudio = true;
      if (TS_VIDEO_TYPES.has(streamType)) hasVideo = true;
      p += 5 + infoLength;
    }
    if (hasAudio) return true;
    return hasVideo ? false : null;
  }
  return null;
}

/** True only when the media is positively a video without any audio track. */
function mediaHasNoAudioTrack(bytes: Uint8Array): boolean {
  if (tsHasAudioTrack(bytes) === false) return true;
  if (mp4HasAudioTrack(bytes) === false) return true;
  return false;
}

function hasSeparateHlsAudio(manifest: string): boolean {
  return /#EXT-X-MEDIA:[^\n]*TYPE=AUDIO/i.test(manifest) && /#EXT-X-STREAM-INF:[^\n]*AUDIO=/i.test(manifest);
}

// A successful master playlist alone isn't enough: stale links often return
// an error page or 404 for the first video fragment. Stop after one chunk even
// if the server ignores Range and starts sending the entire file.
async function checkPlaylist(
  playlist: string,
  manifest: string,
  fetcher: FetchMedia,
  signal: AbortSignal,
): Promise<{ bytes: Uint8Array; separateAudio: boolean } | null> {
  const urls = mediaUrls(manifest, playlist);
  const master = manifest.includes("#EXT-X-STREAM-INF:");
  // Keep default credentials: the hosted app's own /proxy needs the session cookie.
  const options = { signal };
  for (const url of master ? urls : urls.slice(0, 1)) {
    try {
      let mediaPlaylist = manifest;
      let playlistBase = playlist;
      let segment = url;
      let separateAudio = hasSeparateHlsAudio(manifest);
      if (master) {
        const variant = await fetcher(url, options);
        if (!variant.ok) continue;
        const child = await variant.text();
        if (!child.includes("#EXTINF:")) continue;
        mediaPlaylist = child;
        playlistBase = variant.url || url;
        separateAudio = separateAudio || hasSeparateHlsAudio(child);
        [segment] = mediaUrls(child, playlistBase);
      } else if (!manifest.includes("#EXTINF:")) return null;
      if (!segment) continue;
      // An fMP4 playlist's track layout (including whether an audio track
      // exists at all) lives in the EXT-X-MAP init segment, not the fragment.
      let mapBytes: Uint8Array | null = null;
      const mapUri = mediaPlaylist.match(/#EXT-X-MAP:[^\n]*URI="([^"]+)"/i)?.[1];
      if (mapUri) {
        try {
          const mapUrl = new URL(mapUri, playlistBase).href;
          const mapResponse = await fetcher(mapUrl, options);
          mapBytes = await readMediaProbe(mapResponse);
        } catch {
          // No init segment available; the fragment probe still applies.
        }
      }
      const response = await fetcher(segment, { ...options, headers: { Range: PROBE_RANGE } });
      let bytes = await readMediaProbe(response);
      // Some CDNs (Invidious's video proxy, for one) answer a Range request
      // with an empty body and the real bytes only without it.
      if (!bytes) {
        try {
          const full = await fetcher(segment, { ...options, headers: {} });
          bytes = await readMediaProbe(full);
        } catch {
          // Keep checking the next candidate.
        }
      }
      if (bytes) {
        if (mapBytes) {
          const combined = new Uint8Array(mapBytes.length + bytes.length);
          combined.set(mapBytes, 0);
          combined.set(bytes, mapBytes.length);
          bytes = combined;
        }
        return { bytes, separateAudio };
      }
    } catch {
      if (signal.aborted) return null;
    }
  }
  return null;
}

/** Distinguish a dead stream from a working stream with the wrong audio. */
export async function checkStream(stream: Stream, originalLanguage?: string, fetcher = fetchMedia) {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), probeTimeoutMs);
  try {
    if (stream.type === "hls") {
      const response = await fetcher(stream.playlist, { signal, headers: { ...stream.preferredHeaders, ...stream.headers } });
      if (!response.ok) return STREAM_UNAVAILABLE;
      const manifest = await response.text();
      const probe = await checkPlaylist(response.url || stream.playlist, manifest, fetcher, signal);
      if (!probe) return STREAM_UNAVAILABLE;
      // A video-only stream plays silently; never count it as a working source.
      if (!probe.separateAudio && mediaHasNoAudioTrack(probe.bytes)) return STREAM_UNAVAILABLE;
      // The probed fragment carries the real audio layout; a scraper's
      // "English" label does not make a Hindi-first multi-audio stream English.
      const detectedAudio = detectAudioFromBytes(probe.bytes);
      // Reuse the exact master that passed the check for the audio decision.
      return await verifyEnglishAudio(stream, async () => new Response(manifest), originalLanguage, detectedAudio);
    }
    const file = Object.values(stream.qualities ?? {}).find((entry) => entry?.url);
    if (!file) return STREAM_UNAVAILABLE;
    const response = await fetcher(file.url, {
      signal,
      headers: { ...stream.preferredHeaders, ...stream.headers, Range: PROBE_RANGE },
    });
    const bytes = await readMediaProbe(response);
    if (!bytes || mediaHasNoAudioTrack(bytes)) return STREAM_UNAVAILABLE;
    return await verifyEnglishAudio(stream, (url, init) => fetcher(url, { ...init, signal }), originalLanguage, detectAudioFromBytes(bytes));
  } catch {
    return STREAM_UNAVAILABLE;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
