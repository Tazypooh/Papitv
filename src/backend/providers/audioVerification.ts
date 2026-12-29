import type { Stream } from "@movie-web/providers";

import { makeAudioVerificationFetcher } from "@/backend/providers/fetchers";
import { AudioLanguageProof, VerifiedAudioTrack } from "@/stores/player/utils/qualities";
import { isEnglishAudioTrack, isEnglishLanguage, isKnownLanguageCode, normalizeLanguageCode } from "@/utils/language";

export const AUDIO_LANGUAGE_UNVERIFIED = "unverified-audio-language";
const MAX_MP4_METADATA_BYTES = 4 * 1024 * 1024;

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

type AudioMetadataTrack = {
  id?: string | number;
  language?: string | null;
  lang?: string | null;
  name?: string | null;
  label?: string | null;
  url?: string | null;
};

function asAudioTracks(stream: Stream): AudioMetadataTrack[] | null {
  const metadata = stream as Stream & {
    audioLanguage?: string;
    audioTracks?: AudioMetadataTrack[];
    audio?: { language?: string; tracks?: AudioMetadataTrack[] };
  };

  if (Array.isArray(metadata.audioTracks)) return metadata.audioTracks;
  if (Array.isArray(metadata.audio?.tracks)) return metadata.audio.tracks;
  return null;
}

function unknownAudioProof(): AudioLanguageProof {
  return { language: "unknown", tracks: [] };
}

export type DetectedAudio = {
  languages: string[];
  primary?: string;
  source: "ts" | "mp4";
};

const TS_AUDIO_STREAM_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x1c, 0x81, 0x83, 0x84, 0x87]);

/**
 * Reads the audio elementary streams of an MPEG-TS segment and their ISO-639
 * descriptors. The first audio stream is the one a default player renders,
 * which is often a Hindi track even when a scraper calls the stream "English".
 */
function readPmtAudioLanguages(bytes: Uint8Array): { languages: string[]; primary?: string } | null {
  if (bytes.length < 376) return null;
  let pmtPid: number | null = null;
  for (let i = 0; i + 188 <= bytes.length && pmtPid === null; i += 188) {
    if (bytes[i] !== 0x47) return null;
    const pid = ((bytes[i + 1] & 0x1f) << 8) | bytes[i + 2];
    const pusi = (bytes[i + 1] & 0x40) !== 0;
    if (pid !== 0 || !pusi) continue;
    const payload = i + 4;
    const off = payload + 1 + bytes[payload];
    if (off + 8 > bytes.length || bytes[off] !== 0x00) continue;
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
    if (bytes[i] !== 0x47) break;
    const pid = ((bytes[i + 1] & 0x1f) << 8) | bytes[i + 2];
    const pusi = (bytes[i + 1] & 0x40) !== 0;
    if (pid !== pmtPid || !pusi) continue;
    const payload = i + 4;
    const off = payload + 1 + bytes[payload];
    if (off + 12 > bytes.length || bytes[off] !== 0x02) continue;
    const sectionLength = ((bytes[off + 1] & 0x0f) << 8) | bytes[off + 2];
    const programInfoLength = ((bytes[off + 10] & 0x0f) << 8) | bytes[off + 11];
    const end = Math.min(bytes.length, off + 3 + sectionLength - 4);
    const declared: Array<string | undefined> = [];
    for (let p = off + 12 + programInfoLength; p + 5 <= end; ) {
      const streamType = bytes[p];
      const infoLength = ((bytes[p + 3] & 0x0f) << 8) | bytes[p + 4];
      let language: string | undefined;
      for (let d = p + 5; d + 2 <= p + 5 + infoLength && d + 4 < bytes.length; ) {
        const tag = bytes[d];
        const length = bytes[d + 1];
        if (tag === 0x0a && length >= 3) {
          const code = String.fromCharCode(bytes[d + 2], bytes[d + 3], bytes[d + 4]);
          if (/^[a-z]{3}$/i.test(code)) language = normalizeLanguageCode(code) ?? undefined;
        }
        d += 2 + length;
      }
      if (TS_AUDIO_STREAM_TYPES.has(streamType)) declared.push(language);
      p += 5 + infoLength;
    }
    const languages = declared.filter((code): code is string => !!code);
    if (languages.length === 0) return null;
    return { languages, primary: declared[0] };
  }
  return null;
}

/** Detects the real audio language(s) carried by a probed media segment. */
export function detectAudioFromBytes(bytes: Uint8Array): DetectedAudio | null {
  try {
    if (bytes.length >= 188 && bytes[0] === 0x47) {
      const ts = readPmtAudioLanguages(bytes);
      return ts ? { ...ts, source: "ts" } : null;
    }
    const tracks = parseMp4AudioTracks(bytes);
    if (tracks.length === 0) return null;
    const declared = tracks.map((track) => normalizeLanguageCode(track.language));
    const languages = declared.filter((code): code is string => !!code);
    if (languages.length === 0) return null;
    return { languages, primary: declared[0] ?? undefined, source: "mp4" };
  } catch {
    return null;
  }
}

/**
 * A stream may play only English audio, or the title's own original language
 * when that title is not English (anime sub, foreign films). Anything else —
 * Hindi tracks slipped into an "English" source, for one — is turned away.
 */
export function isAllowedAudioProof(proof: AudioLanguageProof | null | undefined, originalLanguage?: string): boolean {
  if (!proof) return false;
  const original = originalLanguage ? normalizeLanguageCode(originalLanguage) : null;
  const primary = proof.primaryLanguage ? normalizeLanguageCode(proof.primaryLanguage) : null;
  if (primary) {
    if (primary === "en") return true;
    return !!original && original !== "en" && primary === original;
  }
  if (proof.language === "en") return true;
  return !!original && original !== "en";
}

function isUnknownLanguage(language?: string | null): boolean {
  const normalized = language?.trim().toLowerCase().replace(/_/g, "-");
  return !normalized || ["und", "unknown", "undefined", "unk", "mul", "zxx", "n/a", "na"].includes(normalized);
}

function hasKnownForeignAudio(language?: string | null, label?: string | null): boolean {
  const normalizedLanguage = language?.trim();
  if (normalizedLanguage && !isUnknownLanguage(normalizedLanguage)) return !isEnglishLanguage(normalizedLanguage);
  const normalizedLabel = label?.trim();
  return !!normalizedLabel && !isUnknownLanguage(normalizedLabel) && !isEnglishLanguage(normalizedLabel);
}

function makeProof(tracks: AudioMetadataTrack[]): AudioLanguageProof | null {
  const verifiedTracks = tracks
    .filter((track) => isEnglishAudioTrack(track.language?.trim() || track.lang?.trim(), track.name ?? track.label))
    .map<VerifiedAudioTrack>((track, index) => ({
      id: String(track.id ?? index),
      language: track.language?.trim() || track.lang?.trim() || "en",
      label: track.name ?? track.label ?? undefined,
      url: track.url ?? undefined,
    }));

  return verifiedTracks.length > 0 ? { language: "en", tracks: verifiedTracks } : null;
}

function getExplicitAudioProof(stream: Stream): AudioLanguageProof | null {
  const tracks = asAudioTracks(stream);
  if (tracks) {
    const hasForeignTrack = tracks.some((track) => hasKnownForeignAudio(track.language?.trim() || track.lang?.trim(), track.name ?? track.label));
    if (stream.type === "file" && hasForeignTrack) return null;
    const proof = makeProof(tracks);
    if (stream.type === "file" && proof && proof.tracks.length !== tracks.length) return unknownAudioProof();
    if (proof) return proof;
    return hasForeignTrack ? null : unknownAudioProof();
  }

  const metadata = stream as Stream & { audioLanguage?: string; audio?: { language?: string } };
  const language = metadata.audioLanguage?.trim() || metadata.audio?.language;
  if (hasKnownForeignAudio(language)) return null;
  if (isEnglishLanguage(language)) return { language: "en", tracks: [] };
  return unknownAudioProof();
}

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

export function parseHlsAudioTracks(manifest: string): VerifiedAudioTrack[] {
  const lines = manifest.split(/\r?\n/).map((line) => line.trim());
  const audioGroups = new Set<string>();
  const variants: Record<string, string | undefined>[] = [];
  const renditions: Array<{ group: string; track: VerifiedAudioTrack }> = [];

  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      variants.push(parseAttributeList(line.slice(line.indexOf(":") + 1)));
      continue;
    }
    if (!line.startsWith("#EXT-X-MEDIA:")) continue;

    const attributes = parseAttributeList(line.slice(line.indexOf(":") + 1));
    if (attributes.TYPE !== "AUDIO" || !attributes["GROUP-ID"]) continue;

    const group = attributes["GROUP-ID"];
    audioGroups.add(group);
    renditions.push({
      group,
      track: {
        id: String(renditions.filter((rendition) => rendition.group === group).length),
        language: attributes.LANGUAGE?.trim() || attributes.NAME || "",
        label: attributes.NAME ?? attributes.LANGUAGE,
        url: attributes.URI,
      },
    });
  }

  if (variants.length === 0 || audioGroups.size === 0) return [];
  const referencedGroups = new Set(variants.map((variant) => variant.AUDIO).filter((group): group is string => !!group));
  if (referencedGroups.size === 0) return [];

  return renditions
    .filter((rendition) => referencedGroups.has(rendition.group))
    .map((rendition) => rendition.track)
    .filter((track) => isEnglishAudioTrack(track.language, track.label));
}

type Mp4Box = { type: string; start: number; payload: number; end: number };

function readBox(bytes: Uint8Array, start: number, limit: number): Mp4Box | null {
  if (start + 8 > limit) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size32 = view.getUint32(start);
  const type = String.fromCharCode(bytes[start + 4], bytes[start + 5], bytes[start + 6], bytes[start + 7]);
  let headerSize = 8;
  let size = size32;
  if (size32 === 1) {
    if (start + 16 > limit) return null;
    const high = view.getUint32(start + 8);
    const low = view.getUint32(start + 12);
    size = high * 2 ** 32 + low;
    headerSize = 16;
  } else if (size32 === 0) {
    size = limit - start;
  }
  if (size < headerSize || start + size > limit) return null;
  return { type, start, payload: start + headerSize, end: start + size };
}

function childBoxes(bytes: Uint8Array, parent: Mp4Box): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  let offset = parent.payload;
  while (offset < parent.end) {
    const box = readBox(bytes, offset, parent.end);
    if (!box) return [];
    boxes.push(box);
    offset = box.end;
  }
  return boxes;
}

function findMoov(bytes: Uint8Array): Mp4Box | null {
  for (let typeOffset = 4; typeOffset + 4 <= bytes.length; typeOffset += 1) {
    if (bytes[typeOffset] !== 0x6d || bytes[typeOffset + 1] !== 0x6f || bytes[typeOffset + 2] !== 0x6f || bytes[typeOffset + 3] !== 0x76) continue;
    const box = readBox(bytes, typeOffset - 4, bytes.length);
    if (box?.type === "moov") return box;
  }
  return null;
}

function readMp4Language(bytes: Uint8Array, mdhd: Mp4Box): string | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[mdhd.payload];
  const languageOffset = mdhd.payload + (version === 1 ? 32 : 20);
  if (languageOffset + 2 > mdhd.end) return null;
  const packed = view.getUint16(languageOffset);
  if (packed === 0 || packed === 0x7fff) return null;
  return [10, 5, 0].map((shift) => String.fromCharCode(((packed >> shift) & 0x1f) + 0x60)).join("");
}

export function parseMp4AudioTracks(bytes: Uint8Array): VerifiedAudioTrack[] {
  const moov = findMoov(bytes);
  if (!moov) return [];

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return childBoxes(bytes, moov)
    .filter((box) => box.type === "trak")
    .map((trak, index) => {
      const children = childBoxes(bytes, trak);
      const tkhd = children.find((box) => box.type === "tkhd");
      const mdia = children.find((box) => box.type === "mdia");
      if (!mdia) return null;
      const mediaBoxes = childBoxes(bytes, mdia);
      const mdhd = mediaBoxes.find((box) => box.type === "mdhd");
      const hdlr = mediaBoxes.find((box) => box.type === "hdlr");
      if (!hdlr || hdlr.payload + 12 > hdlr.end) return null;
      const handler = String.fromCharCode(bytes[hdlr.payload + 8], bytes[hdlr.payload + 9], bytes[hdlr.payload + 10], bytes[hdlr.payload + 11]);
      if (handler !== "soun") return null;
      const trackIdOffset = tkhd ? tkhd.payload + (bytes[tkhd.payload] === 1 ? 20 : 12) : -1;
      const id = trackIdOffset >= 0 && trackIdOffset + 4 <= tkhd!.end ? view.getUint32(trackIdOffset).toString() : String(index);
      const language = mdhd ? readMp4Language(bytes, mdhd) : null;
      return { id, language: language ?? "und" };
    })
    .filter((track): track is VerifiedAudioTrack => track !== null);
}

async function readBounded(response: Response): Promise<Uint8Array | null> {
  const contentLength = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_MP4_METADATA_BYTES) return null;
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.length <= MAX_MP4_METADATA_BYTES ? bytes : null;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_MP4_METADATA_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function getTotalSize(response: Response): number | null {
  const contentRange = response.headers.get("Content-Range");
  const rangeMatch = contentRange?.match(/\/(\d+)$/);
  if (rangeMatch) return Number(rangeMatch[1]);
  const contentLength = Number(response.headers.get("Content-Length"));
  return Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null;
}

async function requestMp4Range(url: string, headers: Record<string, string> | undefined, range: string, fetcher: Fetcher) {
  const response = await fetcher(url, {
    headers: { ...headers, Range: range },
  });
  if (!response.ok) return null;
  const totalSize = getTotalSize(response);
  const bytes = await readBounded(response);
  return bytes ? { bytes, totalSize } : { bytes: null, totalSize };
}

async function verifyMp4Audio(
  stream: Stream & { type: "file" },
  fetcher: Fetcher,
  originalLanguage?: string,
): Promise<{ checked: boolean; proof: AudioLanguageProof | null }> {
  const file = Object.values(stream.qualities ?? {}).find((quality) => quality?.url);
  if (!file?.url) return { checked: false, proof: null };

  try {
    const headers = { ...stream.preferredHeaders, ...stream.headers } as Record<string, string> | undefined;
    const head = await requestMp4Range(file.url, headers, `bytes=0-${MAX_MP4_METADATA_BYTES - 1}`, fetcher);
    if (!head) return { checked: false, proof: null };
    let tracks = head.bytes ? parseMp4AudioTracks(head.bytes) : [];

    if (tracks.length === 0 && head.totalSize && head.totalSize > MAX_MP4_METADATA_BYTES) {
      const start = Math.max(0, head.totalSize - MAX_MP4_METADATA_BYTES);
      const tail = await requestMp4Range(file.url, headers, `bytes=${start}-${head.totalSize - 1}`, fetcher);
      tracks = tail?.bytes ? parseMp4AudioTracks(tail.bytes) : [];
    }

    if (tracks.length === 0) return { checked: false, proof: null };
    const normalized = tracks.map((track) => normalizeLanguageCode(track.language));
    const primary = normalized[0] ?? undefined;
    const languages = normalized.filter((code): code is string => !!code);
    const englishTracks = tracks.filter((_track, index) => normalized[index] === "en");
    const foreignTracks = tracks.filter((_track, index) => !!normalized[index] && normalized[index] !== "en");
    const original = originalLanguage ? normalizeLanguageCode(originalLanguage) : null;

    if (!original || original === "en") {
      if (foreignTracks.length > 0) return { checked: true, proof: null };
      if (englishTracks.length > 0) {
        return { checked: true, proof: { language: "en", tracks: englishTracks, primaryLanguage: "en", audioLanguages: languages } };
      }
      return { checked: true, proof: unknownAudioProof() };
    }
    if (primary === "en" || (!primary && englishTracks.length > 0)) {
      return { checked: true, proof: { language: "en", tracks: englishTracks, primaryLanguage: "en", audioLanguages: languages } };
    }
    if (primary === original) {
      return { checked: true, proof: { ...unknownAudioProof(), primaryLanguage: primary, audioLanguages: languages } };
    }
    if (!primary) return { checked: true, proof: unknownAudioProof() };
    return { checked: true, proof: null };
  } catch {
    return { checked: false, proof: null };
  }
}

function hasReferencedHlsAudioRenditions(manifest: string): boolean {
  const lines = manifest.split(/\r?\n/).map((line) => line.trim());
  const groups = new Set<string>();
  const referencedGroups = new Set<string>();

  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const group = parseAttributeList(line.slice(line.indexOf(":") + 1)).AUDIO;
      if (group) referencedGroups.add(group);
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      const attributes = parseAttributeList(line.slice(line.indexOf(":") + 1));
      if (attributes.TYPE === "AUDIO" && attributes["GROUP-ID"]) groups.add(attributes["GROUP-ID"]);
    }
  }

  return [...referencedGroups].some((group) => groups.has(group));
}

function hasReferencedForeignHlsAudio(manifest: string): boolean {
  const lines = manifest.split(/\r?\n/).map((line) => line.trim());
  const referencedGroups = new Set<string>();
  const renditions: Array<{ group: string; language?: string; label?: string }> = [];

  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const group = parseAttributeList(line.slice(line.indexOf(":") + 1)).AUDIO;
      if (group) referencedGroups.add(group);
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      const attributes = parseAttributeList(line.slice(line.indexOf(":") + 1));
      if (attributes.TYPE === "AUDIO" && attributes["GROUP-ID"]) {
        renditions.push({ group: attributes["GROUP-ID"], language: attributes.LANGUAGE, label: attributes.NAME });
      }
    }
  }

  return renditions.some((rendition) => referencedGroups.has(rendition.group) && hasKnownForeignAudio(rendition.language, rendition.label));
}

const audioMetadataFetcher = makeAudioVerificationFetcher();

// A hung upstream must not stall a whole scrape; give up on the audio check
// and fall back to what the scraper declared.
const AUDIO_CHECK_TIMEOUT_MS = 5000;

function withAudioCheckTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Audio check timed out")), AUDIO_CHECK_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function applyOriginalLanguageFallback(proof: AudioLanguageProof | null, originalLanguage?: string): AudioLanguageProof | null {
  if (proof?.language !== "unknown" || proof.primaryLanguage || !isEnglishLanguage(originalLanguage)) return proof;
  return { language: "en", tracks: [] };
}

export async function verifyEnglishAudio(
  stream: Stream,
  fetcher: Fetcher = audioMetadataFetcher,
  originalLanguage?: string,
  detected?: DetectedAudio | null,
): Promise<AudioLanguageProof | null> {
  // A foreign original's audio is the one users want when watching subbed; do
  // not reject it just because it is not English.
  const isForeignOriginal = !!originalLanguage && isKnownLanguageCode(originalLanguage) && !isEnglishLanguage(originalLanguage);
  const detection = detected && detected.languages.length > 0 ? detected : null;
  const detectedProof = (): AudioLanguageProof | null => {
    if (!detection) return null;
    const primary = detection.primary ? normalizeLanguageCode(detection.primary) ?? undefined : undefined;
    if (primary === "en") {
      return { language: "en", tracks: [], primaryLanguage: "en", audioLanguages: detection.languages };
    }
    return {
      language: "unknown",
      tracks: [],
      ...(primary ? { primaryLanguage: primary } : {}),
      audioLanguages: detection.languages,
    };
  };
  const explicitProof = getExplicitAudioProof(stream);
  if (explicitProof === null) {
    if (!isForeignOriginal) return null;
    return detectedProof() ?? unknownAudioProof();
  }

  const timedFetcher: Fetcher = (input, init) => withAudioCheckTimeout(fetcher(input, init));

  if (stream.type === "hls") {
    try {
      const response = await timedFetcher(stream.playlist, {
        headers: { ...stream.preferredHeaders, ...stream.headers },
      });
      if (!response.ok) return detectedProof() ?? applyOriginalLanguageFallback(explicitProof, originalLanguage);
      const manifest = await withAudioCheckTimeout(response.text());
      const tracks = parseHlsAudioTracks(manifest);
      if (tracks.length > 0) {
        const detectionMeta = detection
          ? {
              ...(detection.primary ? { primaryLanguage: normalizeLanguageCode(detection.primary) ?? undefined } : {}),
              audioLanguages: detection.languages,
            }
          : {};
        return { language: "en", tracks, ...detectionMeta };
      }
      if (hasReferencedHlsAudioRenditions(manifest)) {
        if (hasReferencedForeignHlsAudio(manifest)) return isForeignOriginal ? unknownAudioProof() : null;
        return applyOriginalLanguageFallback(unknownAudioProof(), originalLanguage);
      }
      // No separate audio renditions: the segment's own PMT/moov metadata is
      // the only proof of what the player will actually sound like.
      const detectedResult = detectedProof();
      if (detectedResult) return detectedResult;
      return applyOriginalLanguageFallback(explicitProof, originalLanguage);
    } catch {
      return detectedProof() ?? applyOriginalLanguageFallback(explicitProof, originalLanguage);
    }
  }

  if (stream.type === "file") {
    const metadata = await verifyMp4Audio(stream, timedFetcher, originalLanguage);
    if (metadata.checked) return applyOriginalLanguageFallback(metadata.proof, originalLanguage);
    return detectedProof() ?? applyOriginalLanguageFallback(explicitProof, originalLanguage);
  }

  return null;
}

export class UnverifiedAudioError extends Error {
  constructor() {
    super(AUDIO_LANGUAGE_UNVERIFIED);
    this.name = "UnverifiedAudioError";
  }
}
