import { ASR_SAMPLE_RATE, mixAudioBufferToMono16k, PcmClip } from "@/utils/audioPcm";
import { normalizeLanguageCode } from "@/utils/language";

const TS_AUDIO_STREAM_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x1c, 0x81, 0x83, 0x84, 0x87]);

export type HlsSegmentKey = {
  iv?: string;
  uri: string;
};

export type HlsSegmentByteRange = {
  length: number;
  offset: number;
};

export type HlsSegmentInfo = {
  byteRange?: HlsSegmentByteRange;
  duration: number;
  key?: HlsSegmentKey;
  mapByteRange?: HlsSegmentByteRange;
  mapUrl?: string;
  sequence: number;
  start: number;
  url: string;
};

export type HlsMediaPlaylistInfo = {
  endList: boolean;
  segments: HlsSegmentInfo[];
  targetDuration: number;
};

export type TsAudioStreamInfo = {
  language?: string;
  pid: number;
  streamType: number;
};

function parseAttributeList(value: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([A-Z0-9-]+)=((?:"[^"]*")|[^,]*)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value))) {
    const raw = match[2];
    attributes[match[1]] = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  }
  return attributes;
}

function resolveUri(uri: string, base: string): string | null {
  const trimmed = uri.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  try {
    return new URL(trimmed, base).toString();
  } catch {
    // Proxied playlists can be relative to the page origin.
    if (typeof window !== "undefined") {
      try {
        return new URL(trimmed, window.location.href).toString();
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseByteRange(value: string | undefined): HlsSegmentByteRange | null {
  if (!value) return null;
  const [lengthText, offsetText] = value.trim().split("@");
  const length = Number.parseInt(lengthText, 10);
  if (!Number.isFinite(length) || length <= 0) return null;
  if (offsetText === undefined) return null;
  const offset = Number.parseInt(offsetText, 10);
  if (!Number.isFinite(offset) || offset < 0) return null;
  return { length, offset };
}

export function parseHlsMediaPlaylist(text: string, playlistUrl: string): HlsMediaPlaylistInfo | null {
  if (!text.includes("#EXTM3U")) return null;
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  let targetDuration = 10;
  let endList = false;
  let currentDuration: number | null = null;
  let map: { byteRange?: HlsSegmentByteRange; url: string } | undefined;
  let sequence = 0;
  let currentKey: HlsSegmentKey | undefined;
  let pendingRange: { length: number; offset?: number } | null = null;
  const previousRangeEnd = new Map<string, number>();
  let elapsed = 0;
  const segments: HlsSegmentInfo[] = [];

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("#EXT-X-TARGETDURATION:")) {
      const value = Number(line.slice(line.indexOf(":") + 1));
      if (Number.isFinite(value) && value > 0) targetDuration = value;
      continue;
    }
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      const value = Number.parseInt(line.slice(line.indexOf(":") + 1), 10);
      if (Number.isFinite(value) && value >= 0) sequence = value;
      continue;
    }
    if (line.startsWith("#EXT-X-ENDLIST")) {
      endList = true;
      continue;
    }
    if (line.startsWith("#EXT-X-MAP:")) {
      const attributes = parseAttributeList(line.slice(line.indexOf(":") + 1));
      if (attributes.URI) {
        const url = resolveUri(attributes.URI, playlistUrl);
        if (url) {
          const byteRange = parseByteRange(attributes.BYTERANGE);
          map = byteRange ? { url, byteRange } : { url };
        }
      }
      continue;
    }
    if (line.startsWith("#EXT-X-KEY:")) {
      const attributes = parseAttributeList(line.slice(line.indexOf(":") + 1));
      if (attributes.METHOD === "AES-128" && attributes.URI) {
        const uri = resolveUri(attributes.URI, playlistUrl);
        if (uri) {
          currentKey = { uri };
          if (attributes.IV) currentKey.iv = attributes.IV;
        }
      } else if (!attributes.METHOD || attributes.METHOD === "NONE") {
        currentKey = undefined;
      } else {
        currentKey = undefined;
      }
      continue;
    }
    if (line.startsWith("#EXT-X-BYTERANGE:")) {
      const value = line.slice(line.indexOf(":") + 1).trim();
      const [lengthText, offsetText] = value.split("@");
      const length = Number.parseInt(lengthText, 10);
      if (Number.isFinite(length) && length > 0) {
        pendingRange = { length };
        if (offsetText !== undefined) {
          const offset = Number.parseInt(offsetText, 10);
          if (Number.isFinite(offset) && offset >= 0) pendingRange.offset = offset;
        }
      }
      continue;
    }
    if (line.startsWith("#EXTINF:")) {
      const value = parseFloat(line.slice(line.indexOf(":") + 1));
      currentDuration = Number.isFinite(value) && value > 0 ? value : 0;
      continue;
    }
    if (line.startsWith("#")) continue;
    if (currentDuration === null) continue;
    const url = resolveUri(line, playlistUrl);
    if (url && currentDuration > 0) {
      const segment: HlsSegmentInfo = { url, start: elapsed, duration: currentDuration, sequence };
      if (map) {
        segment.mapUrl = map.url;
        if (map.byteRange) segment.mapByteRange = map.byteRange;
      }
      if (currentKey) segment.key = { ...currentKey };
      if (pendingRange) {
        const offset = pendingRange.offset ?? previousRangeEnd.get(url) ?? 0;
        segment.byteRange = { offset, length: pendingRange.length };
        previousRangeEnd.set(url, offset + pendingRange.length);
      }
      segments.push(segment);
      elapsed += currentDuration;
      sequence += 1;
    }
    currentDuration = null;
    pendingRange = null;
  }

  return { segments, endList, targetDuration };
}

export async function resolveHlsMediaPlaylist(
  sourceUrl: string,
  fetchText: (url: string) => Promise<string | null>,
  preferredLanguage?: string,
): Promise<HlsMediaPlaylistInfo | null> {
  const preferred = normalizeLanguageCode(preferredLanguage);
  const visited = new Set<string>();

  const resolve = async (url: string, depth: number): Promise<HlsMediaPlaylistInfo | null> => {
    if (depth > 4 || visited.has(url)) return null;
    visited.add(url);
    const text = await fetchText(url);
    if (!text || !text.includes("#EXTM3U")) return null;
    if (/#EXTINF:/i.test(text)) {
      const playlist = parseHlsMediaPlaylist(text, url);
      return playlist && playlist.segments.length > 0 ? playlist : null;
    }
    if (!/#EXT-X-STREAM-INF:/i.test(text) && !/#EXT-X-MEDIA:/i.test(text)) return null;

    const lines = text.split(/\r?\n/).map((line) => line.trim());
    const audioCandidates: string[] = [];
    let preferredAudio: string | null = null;
    let defaultAudio: string | null = null;
    for (const line of lines) {
      if (!line.startsWith("#EXT-X-MEDIA:")) continue;
      const attributes = parseAttributeList(line.slice(line.indexOf(":") + 1));
      if (attributes.TYPE !== "AUDIO" || !attributes.URI) continue;
      const resolved = resolveUri(attributes.URI, url);
      if (!resolved) continue;
      if (preferred && normalizeLanguageCode(attributes.LANGUAGE) === preferred && !preferredAudio) {
        preferredAudio = resolved;
      }
      if (attributes.DEFAULT === "YES" && !defaultAudio) defaultAudio = resolved;
      if (!audioCandidates.includes(resolved)) audioCandidates.push(resolved);
    }

    const variants: Array<{ bandwidth: number; url: string }> = [];
    let pendingBandwidth: number | null = null;
    for (const line of lines) {
      if (line.startsWith("#EXT-X-STREAM-INF:")) {
        const attributes = parseAttributeList(line.slice(line.indexOf(":") + 1));
        const bandwidth = Number(attributes.BANDWIDTH);
        pendingBandwidth = Number.isFinite(bandwidth) && bandwidth > 0 ? bandwidth : 0;
        continue;
      }
      if (line.startsWith("#") || !line) continue;
      if (pendingBandwidth === null) continue;
      const resolved = resolveUri(line, url);
      if (resolved) variants.push({ url: resolved, bandwidth: pendingBandwidth });
      pendingBandwidth = null;
    }
    variants.sort((a, b) => a.bandwidth - b.bandwidth);

    const candidates: string[] = [];
    const add = (candidate: string | null | undefined) => {
      if (candidate && !visited.has(candidate) && !candidates.includes(candidate)) candidates.push(candidate);
    };
    add(preferredAudio);
    add(defaultAudio);
    for (const audio of audioCandidates) add(audio);
    for (const variant of variants.slice(0, 3)) add(variant.url);
    for (const variant of variants) add(variant.url);

    for (const candidate of candidates) {
      const playlist = await resolve(candidate, depth + 1);
      if (playlist) return playlist;
    }
    return null;
  };

  return resolve(sourceUrl, 0);
}

function tsPacketPid(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset + 1] & 0x1f) << 8) | bytes[offset + 2];
}

function tsPayloadOffset(bytes: Uint8Array, offset: number): number | null {
  if (bytes[offset] !== 0x47) return null;
  const adaptationControl = (bytes[offset + 3] >> 4) & 3;
  if ((adaptationControl & 1) === 0) return null;
  let cursor = offset + 4;
  if (adaptationControl & 2) {
    if (cursor >= offset + 188) return null;
    cursor += 1 + bytes[cursor];
  }
  return cursor < offset + 188 ? cursor : null;
}

export function readTsAudioStreams(bytes: Uint8Array): TsAudioStreamInfo[] {
  if (bytes.length < 376 || bytes[0] !== 0x47) return [];
  const pmtPids = new Set<number>();

  for (let offset = 0; offset + 188 <= bytes.length; offset += 188) {
    if (bytes[offset] !== 0x47) break;
    if (tsPacketPid(bytes, offset) !== 0 || (bytes[offset + 1] & 0x40) === 0) continue;
    // Some muxers put an adaptation field on PAT packets, so the payload does
    // not always start right after the 4-byte header.
    const payload = tsPayloadOffset(bytes, offset);
    if (payload === null) continue;
    const section = payload + 1 + bytes[payload];
    if (section + 12 > bytes.length || bytes[section] !== 0x00) continue;
    const sectionLength = ((bytes[section + 1] & 0x0f) << 8) | bytes[section + 2];
    const end = Math.min(bytes.length, section + 3 + sectionLength - 4);
    for (let cursor = section + 8; cursor + 4 <= end; cursor += 4) {
      const program = (bytes[cursor] << 8) | bytes[cursor + 1];
      if (program === 0) continue;
      pmtPids.add(((bytes[cursor + 2] & 0x1f) << 8) | bytes[cursor + 3]);
    }
  }
  if (pmtPids.size === 0) return [];

  for (let offset = 0; offset + 188 <= bytes.length; offset += 188) {
    if (bytes[offset] !== 0x47) break;
    const pid = tsPacketPid(bytes, offset);
    if (!pmtPids.has(pid) || (bytes[offset + 1] & 0x40) === 0) continue;
    const payload = tsPayloadOffset(bytes, offset);
    if (payload === null) continue;
    const section = payload + 1 + bytes[payload];
    if (section + 12 > bytes.length || bytes[section] !== 0x02) continue;
    const sectionLength = ((bytes[section + 1] & 0x0f) << 8) | bytes[section + 2];
    const programInfoLength = ((bytes[section + 10] & 0x0f) << 8) | bytes[section + 11];
    const end = Math.min(bytes.length, section + 3 + sectionLength - 4);
    const streams: TsAudioStreamInfo[] = [];
    for (let cursor = section + 12 + programInfoLength; cursor + 5 <= end; ) {
      const streamType = bytes[cursor];
      const elementaryPid = ((bytes[cursor + 1] & 0x1f) << 8) | bytes[cursor + 2];
      const infoLength = ((bytes[cursor + 3] & 0x0f) << 8) | bytes[cursor + 4];
      let language: string | undefined;
      for (let descriptor = cursor + 5; descriptor + 2 <= cursor + 5 + infoLength && descriptor + 4 < bytes.length; ) {
        const tag = bytes[descriptor];
        const length = bytes[descriptor + 1];
        if (tag === 0x0a && length >= 3) {
          const code = String.fromCharCode(bytes[descriptor + 2], bytes[descriptor + 3], bytes[descriptor + 4]);
          if (/^[a-z]{3}$/i.test(code)) language = normalizeLanguageCode(code) ?? undefined;
        }
        descriptor += 2 + length;
      }
      if (TS_AUDIO_STREAM_TYPES.has(streamType)) streams.push({ pid: elementaryPid, streamType, language });
      cursor += 5 + infoLength;
    }
    if (streams.length > 0) return streams;
  }
  return [];
}

export function extractTsAudioElementary(bytes: Uint8Array, pid: number): Uint8Array {
  if (bytes.length < 188 || bytes[0] !== 0x47) return new Uint8Array(0);
  const pesPayloads: Uint8Array[] = [];
  let current: Uint8Array[] = [];
  let currentLength = 0;

  const flush = () => {
    if (currentLength > 0 && current.length > 0) {
      const data = new Uint8Array(currentLength);
      let cursor = 0;
      for (const chunk of current) {
        data.set(chunk, cursor);
        cursor += chunk.length;
      }
      if (
        data.length > 9 &&
        data[0] === 0x00 &&
        data[1] === 0x00 &&
        data[2] === 0x01 &&
        (data[6] & 0xc0) === 0x80
      ) {
        const headerLength = 9 + data[8];
        if (headerLength < data.length) pesPayloads.push(data.subarray(headerLength));
      }
    }
    current = [];
    currentLength = 0;
  };

  for (let offset = 0; offset + 188 <= bytes.length; offset += 188) {
    if (bytes[offset] !== 0x47) break;
    if (tsPacketPid(bytes, offset) !== pid) continue;
    const payloadOffset = tsPayloadOffset(bytes, offset);
    if (payloadOffset === null) continue;
    if ((bytes[offset + 1] & 0x40) !== 0) flush();
    if (currentLength === 0) current = [];
    current.push(bytes.subarray(payloadOffset, offset + 188));
    currentLength += offset + 188 - payloadOffset;
  }
  flush();

  let total = 0;
  for (const payload of pesPayloads) total += payload.length;
  const result = new Uint8Array(total);
  let cursor = 0;
  for (const payload of pesPayloads) {
    result.set(payload, cursor);
    cursor += payload.length;
  }
  return result;
}

/** Keeps only complete ADTS AAC frames so a truncated segment tail does not break decoding. */
export function sanitizeAdts(bytes: Uint8Array): Uint8Array | null {
  let start = -1;
  for (let index = 0; index + 7 < bytes.length; index += 1) {
    if (bytes[index] !== 0xff || (bytes[index + 1] & 0xf6) !== 0xf0) continue;
    const sampleRateIndex = (bytes[index + 2] >> 2) & 0x0f;
    const channelConfig = ((bytes[index + 2] & 1) << 2) | ((bytes[index + 3] >> 6) & 3);
    if (sampleRateIndex >= 13 || channelConfig === 0) continue;
    start = index;
    break;
  }
  if (start < 0) return null;

  const frames: Uint8Array[] = [];
  let cursor = start;
  let total = 0;
  while (cursor + 7 <= bytes.length) {
    if (bytes[cursor] !== 0xff || (bytes[cursor + 1] & 0xf6) !== 0xf0) break;
    const frameLength =
      ((bytes[cursor + 3] & 0x03) << 11) |
      (bytes[cursor + 4] << 3) |
      ((bytes[cursor + 5] >> 5) & 0x07);
    const headerLength = bytes[cursor + 1] & 1 ? 7 : 9;
    if (frameLength < headerLength || cursor + frameLength > bytes.length) break;
    frames.push(bytes.subarray(cursor, cursor + frameLength));
    total += frameLength;
    cursor += frameLength;
  }
  if (frames.length === 0) return null;
  const result = new Uint8Array(total);
  let write = 0;
  for (const frame of frames) {
    result.set(frame, write);
    write += frame.length;
  }
  return result;
}

function sanitizeMpegAudio(bytes: Uint8Array): Uint8Array | null {
  for (let index = 0; index + 4 < bytes.length; index += 1) {
    if (bytes[index] === 0xff && (bytes[index + 1] & 0xe0) === 0xe0) {
      return bytes.subarray(index);
    }
  }
  return null;
}

function hasAc3SyncWord(bytes: Uint8Array): boolean {
  for (let index = 0; index + 1 < bytes.length; index += 1) {
    if (bytes[index] === 0x0b && bytes[index + 1] === 0x77) return true;
  }
  return false;
}

/**
 * Some HLS muxers only write the PAT/PMT into the very first segment, so later
 * segments look like they have no audio stream at all. Audio PES packets are
 * recognisable by their stream_id (0xC0-0xDF) without the tables, which is
 * enough to pick the stream back up.
 */
function detectTsAudioStreamsFallback(bytes: Uint8Array): TsAudioStreamInfo[] {
  const pids: number[] = [];
  for (let offset = 0; offset + 188 <= bytes.length; offset += 188) {
    if (bytes[offset] !== 0x47) break;
    if ((bytes[offset + 1] & 0x40) === 0) continue;
    const payload = tsPayloadOffset(bytes, offset);
    if (payload === null || payload + 4 > offset + 188) continue;
    if (bytes[payload] !== 0x00 || bytes[payload + 1] !== 0x00 || bytes[payload + 2] !== 0x01) continue;
    const streamId = bytes[payload + 3];
    if (!(streamId >= 0xc0 && streamId <= 0xdf) && streamId !== 0xbd) continue;
    const pid = tsPacketPid(bytes, offset);
    if (!pids.includes(pid)) pids.push(pid);
  }
  if (pids.length === 0) return [];
  const detected: TsAudioStreamInfo[] = [];
  for (const pid of pids) {
    const elementary = extractTsAudioElementary(bytes, pid);
    if (elementary.length === 0) continue;
    if (sanitizeAdts(elementary)) {
      detected.push({ pid, streamType: 0x0f });
      continue;
    }
    if (sanitizeMpegAudio(elementary)) {
      detected.push({ pid, streamType: 0x03 });
      continue;
    }
    if (hasAc3SyncWord(elementary)) detected.push({ pid, streamType: 0x81 });
  }
  return detected;
}

type Mp4Box = { end: number; payload: number; start: number; type: string };

function readMp4Box(bytes: Uint8Array, start: number, limit: number): Mp4Box | null {
  if (start + 8 > limit) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size32 = view.getUint32(start);
  const type = String.fromCharCode(bytes[start + 4], bytes[start + 5], bytes[start + 6], bytes[start + 7]);
  let headerSize = 8;
  let size = size32;
  if (size32 === 1) {
    if (start + 16 > limit) return null;
    size = view.getUint32(start + 8) * 2 ** 32 + view.getUint32(start + 12);
    headerSize = 16;
  } else if (size32 === 0) {
    size = limit - start;
  }
  if (size < headerSize || start + size > limit) return null;
  return { type, start, payload: start + headerSize, end: start + size };
}

function mp4Children(bytes: Uint8Array, start: number, end: number): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    const box = readMp4Box(bytes, offset, end);
    if (!box) break;
    boxes.push(box);
    if (box.end <= offset) break;
    offset = box.end;
  }
  return boxes;
}

function findMp4BoxInRange(bytes: Uint8Array, start: number, end: number, type: string, depth = 0): Mp4Box | null {
  for (const box of mp4Children(bytes, start, end)) {
    if (box.type === type) return box;
    if (depth < 2 && (box.type === "wave" || box.type === "sinf" || box.type === "schi")) {
      const nested = findMp4BoxInRange(bytes, box.payload, box.end, type, depth + 1);
      if (nested) return nested;
    }
  }
  const signature = [
    type.charCodeAt(0),
    type.charCodeAt(1),
    type.charCodeAt(2),
    type.charCodeAt(3),
  ];
  for (let offset = start; offset + 8 <= end; offset += 1) {
    if (
      bytes[offset + 4] === signature[0] &&
      bytes[offset + 5] === signature[1] &&
      bytes[offset + 6] === signature[2] &&
      bytes[offset + 7] === signature[3]
    ) {
      const box = readMp4Box(bytes, offset, end);
      if (box?.type === type) return box;
    }
  }
  return null;
}

type Mp4AudioSpecificConfig = {
  channelConfig: number;
  profile: number;
  sampleRate: number;
  sampleRateIndex: number;
};

const AAC_SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function aacSampleRateIndex(sampleRate: number): number {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return 4;
  let best = 4;
  let bestDistance = Number.POSITIVE_INFINITY;
  AAC_SAMPLE_RATES.forEach((rate, index) => {
    const distance = Math.abs(rate - sampleRate);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

export function parseAudioSpecificConfig(asc: Uint8Array): Mp4AudioSpecificConfig | null {
  if (asc.length < 2) return null;
  let bit = 0;
  const readBits = (count: number): number => {
    let value = 0;
    for (let index = 0; index < count; index += 1) {
      const byte = asc[bit >> 3];
      if (byte === undefined) return value << (count - index - 1);
      const current = (byte >> (7 - (bit & 7))) & 1;
      value = (value << 1) | current;
      bit += 1;
    }
    return value;
  };
  let objectType = readBits(5);
  if (objectType === 31) objectType = 32 + readBits(6);
  const frequencyIndex = readBits(4);
  let sampleRate = frequencyIndex < AAC_SAMPLE_RATES.length ? AAC_SAMPLE_RATES[frequencyIndex] : 48000;
  if (frequencyIndex === 15) sampleRate = readBits(24);
  let channelConfig = readBits(4);
  if (objectType === 5 || objectType === 29) {
    const extensionFrequencyIndex = readBits(4);
    if (extensionFrequencyIndex === 15) readBits(24);
    const baseObjectType = readBits(5);
    if (baseObjectType > 0 && baseObjectType !== 31) objectType = baseObjectType;
  }
  if (channelConfig === 0) channelConfig = 2;
  const profile = objectType >= 1 && objectType <= 4 ? objectType - 1 : 1;
  return {
    channelConfig: channelConfig >= 1 && channelConfig <= 7 ? channelConfig : 2,
    profile,
    sampleRate,
    sampleRateIndex: frequencyIndex < AAC_SAMPLE_RATES.length ? frequencyIndex : aacSampleRateIndex(sampleRate),
  };
}

function readMp4Descriptor(bytes: Uint8Array, offset: number, end: number): { end: number; payload: number; tag: number } | null {
  if (offset >= end) return null;
  const tag = bytes[offset];
  let cursor = offset + 1;
  let length = 0;
  let count = 0;
  while (cursor < end && count < 4) {
    const byte = bytes[cursor];
    cursor += 1;
    count += 1;
    length = (length << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) break;
  }
  return { tag, payload: cursor, end: Math.min(end, cursor + length) };
}

function findAscInDescriptors(bytes: Uint8Array, start: number, end: number, depth = 0): Uint8Array | null {
  if (depth > 6) return null;
  let offset = start;
  while (offset < end) {
    const descriptor = readMp4Descriptor(bytes, offset, end);
    if (!descriptor) return null;
    if (descriptor.tag === 0x05) {
      return descriptor.end > descriptor.payload ? bytes.slice(descriptor.payload, descriptor.end) : null;
    }
    let nestedStart = -1;
    if (descriptor.tag === 0x03) {
      if (descriptor.payload + 3 <= descriptor.end) {
        const flags = bytes[descriptor.payload + 2];
        let cursor = descriptor.payload + 3;
        if (flags & 0x80) cursor += 2;
        if (flags & 0x40) {
          if (cursor < descriptor.end) cursor += 1 + bytes[cursor];
        }
        if (flags & 0x20) cursor += 2;
        nestedStart = cursor;
      }
    } else if (descriptor.tag === 0x04) {
      nestedStart = descriptor.payload + 13;
    }
    if (nestedStart >= 0 && nestedStart < descriptor.end) {
      const nested = findAscInDescriptors(bytes, nestedStart, descriptor.end, depth + 1);
      if (nested) return nested;
    }
    if (descriptor.end <= offset) break;
    offset = descriptor.end;
  }
  return null;
}

function parseEsdsAsc(bytes: Uint8Array, esds: Mp4Box): Uint8Array | null {
  if (esds.payload + 4 > esds.end) return null;
  return findAscInDescriptors(bytes, esds.payload + 4, esds.end);
}

function readMp4Language(bytes: Uint8Array, mdhd: Mp4Box): string | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[mdhd.payload];
  const languageOffset = mdhd.payload + (version === 1 ? 32 : 20);
  if (languageOffset + 2 > mdhd.end) return undefined;
  const packed = view.getUint16(languageOffset);
  if (!packed || packed === 0x7fff) return undefined;
  const code = [10, 5, 0].map((shift) => String.fromCharCode(((packed >> shift) & 0x1f) + 0x60)).join("");
  return normalizeLanguageCode(code) ?? undefined;
}

type Fmp4AudioTrack = {
  asc?: Uint8Array;
  channelConfig: number;
  codec: string;
  defaultDuration: number;
  defaultSize: number;
  id: number;
  language?: string;
  profile: number;
  sampleRate: number;
  sampleRateIndex: number;
};

function findStsdAudioEntry(bytes: Uint8Array, stsd: Mp4Box): Mp4Box | null {
  if (stsd.payload + 8 > stsd.end) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(stsd.payload + 4);
  let offset = stsd.payload + 8;
  for (let index = 0; index < count && offset + 8 <= stsd.end; index += 1) {
    const entry = readMp4Box(bytes, offset, stsd.end);
    if (!entry) break;
    if (entry.type === "mp4a" || entry.type === "ac-3" || entry.type === "ec-3" || entry.type === "Opus" || entry.type === "fLaC" || entry.type === "alac") {
      return entry;
    }
    offset = entry.end;
  }
  return null;
}

function parseFmp4Init(bytes: Uint8Array, preferredLanguage?: string): Fmp4AudioTrack | null {
  let moov: Mp4Box | null = null;
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    const box = readMp4Box(bytes, offset, bytes.length);
    if (!box) break;
    if (box.type === "moov") {
      moov = box;
      break;
    }
    offset = box.end;
  }
  if (!moov) {
    for (let index = 4; index + 4 <= bytes.length; index += 1) {
      if (bytes[index] !== 0x6d || bytes[index + 1] !== 0x6f || bytes[index + 2] !== 0x6f || bytes[index + 3] !== 0x76) continue;
      const candidate = readMp4Box(bytes, index - 4, bytes.length);
      if (candidate?.type === "moov") {
        moov = candidate;
        break;
      }
    }
  }
  if (!moov) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const trexDefaults = new Map<number, { duration: number; size: number }>();
  const moovChildren = mp4Children(bytes, moov.payload, moov.end);
  for (const child of moovChildren) {
    if (child.type !== "mvex") continue;
    for (const trex of mp4Children(bytes, child.payload, child.end)) {
      if (trex.type !== "trex" || trex.end < trex.payload + 24) continue;
      const id = view.getUint32(trex.payload + 4);
      trexDefaults.set(id, { duration: view.getUint32(trex.payload + 12), size: view.getUint32(trex.payload + 16) });
    }
  }

  const tracks: Fmp4AudioTrack[] = [];
  for (const trak of moovChildren.filter((box) => box.type === "trak")) {
    const trakChildren = mp4Children(bytes, trak.payload, trak.end);
    const tkhd = trakChildren.find((box) => box.type === "tkhd");
    const mdia = trakChildren.find((box) => box.type === "mdia");
    if (!mdia) continue;
    const mdiaChildren = mp4Children(bytes, mdia.payload, mdia.end);
    const hdlr = mdiaChildren.find((box) => box.type === "hdlr");
    if (!hdlr || hdlr.payload + 12 > hdlr.end) continue;
    const handler = String.fromCharCode(bytes[hdlr.payload + 8], bytes[hdlr.payload + 9], bytes[hdlr.payload + 10], bytes[hdlr.payload + 11]);
    if (handler !== "soun") continue;

    let id = tracks.length + 1;
    if (tkhd) {
      const version = bytes[tkhd.payload];
      const idOffset = tkhd.payload + (version === 1 ? 20 : 12);
      if (idOffset + 4 <= tkhd.end) id = view.getUint32(idOffset);
    }
    const mdhd = mdiaChildren.find((box) => box.type === "mdhd");
    const language = mdhd ? readMp4Language(bytes, mdhd) : undefined;
    const minf = mdiaChildren.find((box) => box.type === "minf");
    const stbl = minf ? mp4Children(bytes, minf.payload, minf.end).find((box) => box.type === "stbl") : null;
    const stsd = stbl ? mp4Children(bytes, stbl.payload, stbl.end).find((box) => box.type === "stsd") : null;
    const entry = stsd ? findStsdAudioEntry(bytes, stsd) : null;
    if (!entry) continue;

    const codec = entry.type;
    let asc: Uint8Array | undefined;
    let channelCount = 2;
    let sampleRate = 0;
    if (codec === "mp4a") {
      const version = entry.payload + 10 <= entry.end ? view.getUint16(entry.payload + 8) : 0;
      if (entry.payload + 18 <= entry.end) channelCount = view.getUint16(entry.payload + 16);
      if (entry.payload + 28 <= entry.end) sampleRate = view.getUint32(entry.payload + 24) / 65536;
      const childStart = entry.payload + 28 + (version === 1 ? 16 : version === 2 ? 36 : 0);
      const esds =
        findMp4BoxInRange(bytes, childStart, entry.end, "esds") ??
        findMp4BoxInRange(bytes, entry.payload + 28, entry.end, "esds");
      if (esds) asc = parseEsdsAsc(bytes, esds) ?? undefined;
    }
    const config = asc ? parseAudioSpecificConfig(asc) : null;
    const sampleRateIndex = config?.sampleRateIndex ?? aacSampleRateIndex(sampleRate);
    const defaults = trexDefaults.get(id);
    tracks.push({
      id,
      codec,
      language,
      asc,
      channelConfig: config?.channelConfig ?? (channelCount >= 1 && channelCount <= 7 ? channelCount : 2),
      profile: config?.profile ?? 1,
      sampleRate: config?.sampleRate || sampleRate || AAC_SAMPLE_RATES[sampleRateIndex] || 48000,
      sampleRateIndex,
      defaultDuration: defaults?.duration ?? 0,
      defaultSize: defaults?.size ?? 0,
    });
  }
  if (tracks.length === 0) return null;
  const preferred = normalizeLanguageCode(preferredLanguage);
  return (preferred ? tracks.find((track) => normalizeLanguageCode(track.language) === preferred) : undefined) ?? tracks[0];
}

function extractFmp4Samples(track: Fmp4AudioTrack, segmentBytes: Uint8Array): Uint8Array[] | null {
  const view = new DataView(segmentBytes.buffer, segmentBytes.byteOffset, segmentBytes.byteLength);
  const boxes: Mp4Box[] = [];
  let offset = 0;
  while (offset + 8 <= segmentBytes.length) {
    const box = readMp4Box(segmentBytes, offset, segmentBytes.length);
    if (!box) break;
    boxes.push(box);
    offset = box.end;
  }
  if (boxes.length === 0) return null;
  const samples: Uint8Array[] = [];
  for (let index = 0; index < boxes.length; index += 1) {
    const moof = boxes[index];
    if (moof.type !== "moof") continue;
    let mdat: Mp4Box | null = null;
    for (let next = index + 1; next < boxes.length; next += 1) {
      if (boxes[next].type === "mdat") {
        mdat = boxes[next];
        break;
      }
      if (boxes[next].type === "moof") break;
    }
    if (!mdat) continue;
    let mdatCursor = mdat.payload;
    const trafs = mp4Children(segmentBytes, moof.payload, moof.end).filter((box) => box.type === "traf");
    for (const traf of trafs) {
      const children = mp4Children(segmentBytes, traf.payload, traf.end);
      const tfhd = children.find((box) => box.type === "tfhd");
      if (!tfhd || tfhd.payload + 8 > tfhd.end) continue;
      const tfhdFlags = view.getUint32(tfhd.payload) & 0xffffff;
      let cursor = tfhd.payload + 4;
      const trackId = view.getUint32(cursor);
      cursor += 4;
      let baseOffset = moof.start;
      if (tfhdFlags & 0x000001) {
        if (cursor + 8 > tfhd.end) continue;
        baseOffset = view.getUint32(cursor) * 2 ** 32 + view.getUint32(cursor + 4);
        cursor += 8;
      }
      if (tfhdFlags & 0x000002) cursor += 4;
      let defaultDuration = track.defaultDuration;
      let defaultSize = track.defaultSize;
      if (tfhdFlags & 0x000008) {
        if (cursor + 4 > tfhd.end) continue;
        defaultDuration = view.getUint32(cursor);
        cursor += 4;
      }
      if (tfhdFlags & 0x000010) {
        if (cursor + 4 > tfhd.end) continue;
        defaultSize = view.getUint32(cursor);
        cursor += 4;
      }
      if (tfhdFlags & 0x000020) cursor += 4;
      void defaultDuration;

      for (const trun of children.filter((box) => box.type === "trun")) {
        if (trun.payload + 8 > trun.end) continue;
        const trunFlags = view.getUint32(trun.payload) & 0xffffff;
        let position = trun.payload + 4;
        const sampleCount = view.getUint32(position);
        position += 4;
        let dataOffset: number | null = null;
        if (trunFlags & 0x000001) {
          if (position + 4 > trun.end) break;
          dataOffset = view.getInt32(position);
          position += 4;
        }
        if (trunFlags & 0x000004) {
          if (position + 4 > trun.end) break;
          position += 4;
        }
        let sampleCursor: number;
        if (dataOffset !== null) {
          const candidates = [baseOffset + dataOffset, moof.start + dataOffset];
          const found = candidates.find((candidate) => candidate >= mdat!.payload && candidate <= mdat!.end);
          sampleCursor = found ?? mdat.payload;
        } else {
          sampleCursor = mdatCursor;
        }
        for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
          if (trunFlags & 0x000100) {
            if (position + 4 > trun.end) break;
            position += 4;
          }
          let sampleSize = defaultSize;
          if (trunFlags & 0x000200) {
            if (position + 4 > trun.end) break;
            sampleSize = view.getUint32(position);
            position += 4;
          }
          if (trunFlags & 0x000400) {
            if (position + 4 > trun.end) break;
            position += 4;
          }
          if (trunFlags & 0x000800) {
            if (position + 4 > trun.end) break;
            position += 4;
          }
          if (!sampleSize) {
            if (sampleCount === 1) sampleSize = mdat.end - sampleCursor;
            else break;
          }
          if (sampleSize <= 0 || sampleCursor < mdat.payload || sampleCursor + sampleSize > mdat.end) break;
          if (trackId === track.id) samples.push(segmentBytes.subarray(sampleCursor, sampleCursor + sampleSize));
          sampleCursor += sampleSize;
        }
        if (sampleCursor > mdatCursor) mdatCursor = sampleCursor;
      }
    }
  }
  return samples.length > 0 ? samples : null;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const result = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    result.set(chunk, cursor);
    cursor += chunk.length;
  }
  return result;
}

function adtsFrame(sample: Uint8Array, track: Fmp4AudioTrack): Uint8Array {
  if (sample.length >= 7 && sample[0] === 0xff && (sample[1] & 0xf6) === 0xf0) return sample;
  const frameLength = 7 + sample.length;
  const frame = new Uint8Array(frameLength);
  frame[0] = 0xff;
  frame[1] = 0xf1;
  frame[2] = ((track.profile & 0x03) << 6) | ((track.sampleRateIndex & 0x0f) << 2) | ((track.channelConfig >> 2) & 0x01);
  frame[3] = ((track.channelConfig & 0x03) << 6) | ((frameLength >> 11) & 0x03);
  frame[4] = (frameLength >> 3) & 0xff;
  frame[5] = ((frameLength & 0x07) << 5) | 0x1f;
  frame[6] = 0xfc;
  frame.set(sample, 7);
  return frame;
}

export function extractFmp4Audio(
  initBytes: Uint8Array | null | undefined,
  segmentBytes: Uint8Array,
  preferredLanguage?: string,
): Uint8Array | null {
  if (!initBytes || initBytes.length === 0) return null;
  const track = parseFmp4Init(initBytes, preferredLanguage);
  if (!track) return null;
  const samples = extractFmp4Samples(track, segmentBytes);
  if (!samples) return null;
  if (track.codec === "mp4a") return concatBytes(samples.map((sample) => adtsFrame(sample, track)));
  if (track.codec === "ac-3" || track.codec === "ec-3" || track.codec === "Opus" || track.codec === "fLaC") {
    return concatBytes(samples);
  }
  return null;
}

function prepareFmp4Audio(initBytes: Uint8Array | null | undefined, segmentBytes: Uint8Array, preferredLanguage?: string): Uint8Array | null {
  const extracted = extractFmp4Audio(initBytes, segmentBytes, preferredLanguage);
  if (extracted && extracted.length > 0) return extracted;
  if (!initBytes || initBytes.length === 0) return null;
  return concatBytes([initBytes, segmentBytes]);
}

export function prepareDecodableAudio(
  segmentBytes: Uint8Array,
  initBytes?: Uint8Array | null,
  preferredLanguage?: string,
): Uint8Array | null {
  if (segmentBytes.length >= 188 && segmentBytes[0] === 0x47) {
    const fromPsi = readTsAudioStreams(segmentBytes);
    const streams = fromPsi.length > 0 ? fromPsi : detectTsAudioStreamsFallback(segmentBytes);
    if (streams.length === 0) return null;
    const preferred = normalizeLanguageCode(preferredLanguage);
    const isAac = (stream: TsAudioStreamInfo) => stream.streamType === 0x0f || stream.streamType === 0x11 || stream.streamType === 0x1c;
    const isMpeg = (stream: TsAudioStreamInfo) => stream.streamType === 0x03 || stream.streamType === 0x04;
    const ordered = [
      ...streams.filter((stream) => isAac(stream) && preferred && stream.language === preferred),
      ...streams.filter(isAac),
      ...streams.filter((stream) => preferred && stream.language === preferred && !isAac(stream)),
      ...streams.filter(isMpeg),
      ...streams,
    ];
    const seen = new Set<number>();
    for (const stream of ordered) {
      if (seen.has(stream.pid)) continue;
      seen.add(stream.pid);
      const elementary = extractTsAudioElementary(segmentBytes, stream.pid);
      if (elementary.length === 0) continue;
      if (isAac(stream)) {
        const adts = sanitizeAdts(elementary);
        if (adts) return adts;
        if (stream.streamType === 0x11) {
          for (let index = 0; index + 1 < elementary.length; index += 1) {
            if (elementary[index] === 0x56 && (elementary[index + 1] & 0xe0) === 0xe0) {
              return elementary.subarray(index);
            }
          }
        }
        continue;
      }
      if (isMpeg(stream)) {
        const mp3 = sanitizeMpegAudio(elementary);
        if (mp3) return mp3;
        continue;
      }
      for (let index = 0; index + 1 < elementary.length; index += 1) {
        if (elementary[index] === 0x0b && elementary[index + 1] === 0x77) {
          return elementary.subarray(index);
        }
      }
    }
    const fallback = detectTsAudioStreamsFallback(segmentBytes);
    if (fromPsi.length > 0 && fallback.length > 0) {
      for (const stream of fallback) {
        if (seen.has(stream.pid)) continue;
        const elementary = extractTsAudioElementary(segmentBytes, stream.pid);
        if (elementary.length === 0) continue;
        const adts = sanitizeAdts(elementary);
        if (adts) return adts;
      }
    }
    return null;
  }
  if (initBytes && initBytes.length > 0) {
    return prepareFmp4Audio(initBytes, segmentBytes, preferredLanguage);
  }
  if (segmentBytes.length >= 7 && segmentBytes[0] === 0xff && (segmentBytes[1] & 0xf6) === 0xf0) {
    return sanitizeAdts(segmentBytes) ?? segmentBytes;
  }
  return segmentBytes.length > 0 ? segmentBytes : null;
}

type DecodableAudioContext = BaseAudioContext & {
  decodeAudioData: (audioData: ArrayBuffer) => Promise<AudioBuffer>;
};

export function createDecodeContext(): BaseAudioContext | null {
  try {
    const Offline =
      window.OfflineAudioContext ??
      (window as typeof window & { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (Offline) return new Offline(2, 1, 48000);
  } catch {
    // Fall back to a regular context.
  }
  try {
    const AudioCtor =
      window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtor) return new AudioCtor();
  } catch {
    // No Web Audio available.
  }
  return null;
}

function decodeAudioBuffer(context: BaseAudioContext, bytes: Uint8Array): Promise<AudioBuffer> {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const decodable = context as DecodableAudioContext;
  return decodable.decodeAudioData(copy.buffer);
}

export type HlsAudioAnalyzerOptions = {
  createContext?: () => BaseAudioContext | null;
  fetcher?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
};

export class HlsAudioAnalyzer {
  private readonly sourceUrl: string;
  private readonly fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  private playlistPromises = new Map<string, Promise<HlsMediaPlaylistInfo | null>>();
  private audioSegmentCache = new Map<string, Promise<Float32Array | null>>();
  private initCache = new Map<string, Promise<Uint8Array | null>>();
  private keyCache = new Map<string, Promise<Uint8Array | null>>();
  private context: BaseAudioContext | null = null;
  private readonly createContext: () => BaseAudioContext | null;

  constructor(sourceUrl: string, options: HlsAudioAnalyzerOptions = {}) {
    this.sourceUrl = sourceUrl;
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    this.createContext = options.createContext ?? createDecodeContext;
  }

  private async fetchText(url: string): Promise<string | null> {
    try {
      const response = await this.fetcher(url, { credentials: "same-origin" });
      return response.ok ? await response.text() : null;
    } catch {
      return null;
    }
  }

  private async fetchBytes(url: string, byteRange?: HlsSegmentByteRange): Promise<Uint8Array | null> {
    try {
      const init: RequestInit = { credentials: "same-origin" };
      if (byteRange) {
        init.headers = { Range: `bytes=${byteRange.offset}-${byteRange.offset + byteRange.length - 1}` };
      }
      const response = await this.fetcher(url, init);
      if (!response.ok) return null;
      if (!byteRange) return new Uint8Array(await response.arrayBuffer());
      if (response.status === 206) return new Uint8Array(await response.arrayBuffer());
      const end = byteRange.offset + byteRange.length;
      if (!response.body) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        return bytes.length >= end ? bytes.subarray(byteRange.offset, end) : bytes;
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (total < end) {
          const { done, value } = await reader.read();
          if (done || !value?.length) break;
          const remaining = end - total;
          const chunk = value.length > remaining ? value.subarray(0, remaining) : value;
          chunks.push(chunk);
          total += chunk.length;
        }
      } finally {
        void reader.cancel().catch(() => undefined);
      }
      if (total < end) return null;
      const combined = new Uint8Array(total);
      let cursor = 0;
      for (const chunk of chunks) {
        combined.set(chunk, cursor);
        cursor += chunk.length;
      }
      return combined.subarray(byteRange.offset, end);
    } catch {
      return null;
    }
  }

  private getKeyBytes(uri: string): Promise<Uint8Array | null> {
    let pending = this.keyCache.get(uri);
    if (!pending) {
      pending = this.fetchBytes(uri);
      this.keyCache.set(uri, pending);
      pending.then((value) => {
        if (!value) this.keyCache.delete(uri);
      }).catch(() => {
        this.keyCache.delete(uri);
      });
    }
    return pending;
  }

  private async decryptSegment(segment: HlsSegmentInfo, bytes: Uint8Array): Promise<Uint8Array | null> {
    if (!segment.key) return bytes;
    const keyBytes = await this.getKeyBytes(segment.key.uri);
    if (!keyBytes || keyBytes.length !== 16) return null;
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const iv = new Uint8Array(16);
    if (segment.key.iv) {
      const hex = segment.key.iv.replace(/^0x/i, "");
      if (hex.length < 32) return null;
      for (let index = 0; index < 16; index += 1) {
        const value = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
        if (!Number.isFinite(value)) return null;
        iv[index] = value;
      }
    } else {
      const view = new DataView(iv.buffer);
      const sequence = segment.sequence ?? 0;
      view.setUint32(8, Math.floor(sequence / 2 ** 32));
      view.setUint32(12, sequence >>> 0);
    }
    try {
      const key = await subtle.importKey("raw", keyBytes.slice().buffer, { name: "AES-CBC" }, false, ["decrypt"]);
      const plain = await subtle.decrypt({ name: "AES-CBC", iv }, key, bytes.slice().buffer);
      return new Uint8Array(plain);
    } catch {
      return null;
    }
  }

  private getPlaylist(language?: string): Promise<HlsMediaPlaylistInfo | null> {
    const key = normalizeLanguageCode(language) ?? "";
    let pending = this.playlistPromises.get(key);
    if (!pending) {
      pending = resolveHlsMediaPlaylist(this.sourceUrl, (url) => this.fetchText(url), language);
      this.playlistPromises.set(key, pending);
      pending.then((playlist) => {
        if (!playlist) this.playlistPromises.delete(key);
      }).catch(() => {
        this.playlistPromises.delete(key);
      });
    }
    return pending;
  }

  private getInitBytes(url: string, byteRange?: HlsSegmentByteRange): Promise<Uint8Array | null> {
    const key = `${url}:${byteRange?.offset ?? 0}:${byteRange?.length ?? 0}`;
    let pending = this.initCache.get(key);
    if (!pending) {
      pending = this.fetchBytes(url, byteRange);
      this.initCache.set(key, pending);
      pending.then((value) => {
        if (!value) this.initCache.delete(key);
      }).catch(() => {
        this.initCache.delete(key);
      });
    }
    return pending;
  }

  private segmentPcm(segment: HlsSegmentInfo, language?: string): Promise<Float32Array | null> {
    const cacheKey = `${normalizeLanguageCode(language) ?? ""}:${segment.url}:${segment.byteRange?.offset ?? 0}:${segment.byteRange?.length ?? 0}`;
    const cached = this.audioSegmentCache.get(cacheKey);
    if (cached) return cached;
    const pending = (async () => {
      if (!this.context) this.context = this.createContext();
      if (!this.context) return null;
      const [rawBytes, initBytes] = await Promise.all([
        this.fetchBytes(segment.url, segment.byteRange),
        segment.mapUrl ? this.getInitBytes(segment.mapUrl, segment.mapByteRange) : Promise.resolve(null),
      ]);
      if (!rawBytes) return null;
      const segmentBytes = await this.decryptSegment(segment, rawBytes);
      if (!segmentBytes) return null;
      try {
        const audio = prepareDecodableAudio(segmentBytes, initBytes, language);
        if (!audio || audio.length === 0) return null;
        const buffer = await decodeAudioBuffer(this.context, audio);
        const pcm = mixAudioBufferToMono16k(buffer);
        if (this.audioSegmentCache.size > 32) {
          const oldest = this.audioSegmentCache.keys().next().value;
          if (oldest) this.audioSegmentCache.delete(oldest);
        }
        return pcm;
      } catch {
        return null;
      }
    })();
    this.audioSegmentCache.set(cacheKey, pending);
    pending.then((value) => {
      if (!value) this.audioSegmentCache.delete(cacheKey);
    }).catch(() => {
      this.audioSegmentCache.delete(cacheKey);
    });
    return pending;
  }

  async playlistRange(language?: string): Promise<{ end: number; endList: boolean; start: number } | null> {
    const playlist = await this.getPlaylist(language);
    if (!playlist || playlist.segments.length === 0) return null;
    const first = playlist.segments[0];
    const last = playlist.segments[playlist.segments.length - 1];
    return { start: first.start, end: last.start + last.duration, endList: playlist.endList };
  }

  async audioForWindow(windowStart: number, windowSeconds: number, language?: string): Promise<PcmClip | null> {
    if (!Number.isFinite(windowStart) || !Number.isFinite(windowSeconds) || windowSeconds <= 0) return null;
    const playlist = await this.getPlaylist(language);
    if (!playlist) return null;
    const windowEnd = windowStart + windowSeconds;
    const segments = playlist.segments
      .filter((segment) => segment.start + segment.duration > windowStart && segment.start < windowEnd)
      .slice(0, 18);
    if (segments.length === 0) return null;

    const results: Array<Float32Array | null> = new Array(segments.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < segments.length) {
        const index = next;
        next += 1;
        results[index] = await this.segmentPcm(segments[index], language);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);

    const totalSamples = Math.round(windowSeconds * ASR_SAMPLE_RATE);
    const output = new Float32Array(totalSamples);
    const covered = new Uint8Array(totalSamples);
    let coveredSamples = 0;
    for (let index = 0; index < segments.length; index += 1) {
      const pcm = results[index];
      if (!pcm || pcm.length === 0) continue;
      const segment = segments[index];
      const segmentEnd = segment.start + pcm.length / ASR_SAMPLE_RATE;
      const overlapStart = Math.max(windowStart, segment.start);
      const overlapEnd = Math.min(windowEnd, segmentEnd);
      if (overlapEnd <= overlapStart) continue;
      const outputStart = Math.max(0, Math.round((overlapStart - windowStart) * ASR_SAMPLE_RATE));
      const outputEnd = Math.min(totalSamples, Math.round((overlapEnd - windowStart) * ASR_SAMPLE_RATE));
      const sourceStart = Math.max(0, Math.round((overlapStart - segment.start) * ASR_SAMPLE_RATE));
      for (let cursor = outputStart; cursor < outputEnd; cursor += 1) {
        const source = sourceStart + (cursor - outputStart);
        if (source < 0 || source >= pcm.length) continue;
        output[cursor] = pcm[source];
        if (!covered[cursor]) {
          covered[cursor] = 1;
          coveredSamples += 1;
        }
      }
    }
    if (totalSamples === 0 || coveredSamples / totalSamples < 0.7) return null;
    return {
      duration: windowSeconds,
      sampleRate: ASR_SAMPLE_RATE,
      samples: output,
      start: windowStart,
    };
  }

}
