import { describe, expect, it, vi } from "vitest";

import {
  detectAudioFromBytes,
  isAllowedAudioProof,
  parseHlsAudioTracks,
  parseMp4AudioTracks,
  verifyEnglishAudio,
} from "@/backend/providers/audioVerification";
import type { Stream } from "@movie-web/providers";

function box(type: string, payload: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(payload.length + 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, bytes.length);
  bytes.set([...type].map((character) => character.charCodeAt(0)), 4);
  bytes.set(payload, 8);
  return bytes;
}

function concat(...values: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(values.reduce((length, value) => length + value.length, 0));
  let offset = 0;
  for (const value of values) {
    bytes.set(value, offset);
    offset += value.length;
  }
  return bytes;
}

function mp4WithAudioLanguage(language: string, ...otherLanguages: string[]): Uint8Array {
  const tracks = [language, ...otherLanguages].map((trackLanguage, index) => {
    const tkhd = new Uint8Array(16);
    new DataView(tkhd.buffer).setUint32(12, index + 1);

    const mdhd = new Uint8Array(24);
    const languageValue = [...trackLanguage].reduce((value, character) => (value << 5) | (character.charCodeAt(0) - 0x60), 0);
    new DataView(mdhd.buffer).setUint16(20, languageValue);

    const hdlr = new Uint8Array(12);
    hdlr.set([..."soun"].map((character) => character.charCodeAt(0)), 8);

    return box("trak", concat(box("tkhd", tkhd), box("mdia", concat(box("mdhd", mdhd), box("hdlr", hdlr)))));
  });
  return box("moov", concat(...tracks));
}

const asStream = (stream: object) => stream as Stream;

function tsPacket(pid: number, payload: Uint8Array, pusi: boolean): Uint8Array {
  const packet = new Uint8Array(188).fill(0xff);
  packet[0] = 0x47;
  packet[1] = (pusi ? 0x40 : 0) | ((pid >> 8) & 0x1f);
  packet[2] = pid & 0xff;
  packet[3] = 0x10;
  packet.set(payload.subarray(0, 184), 4);
  return packet;
}

function tsWithAudioLanguages(...languages: Array<string | null>): Uint8Array {
  const pmtPid = 0x100;
  const pat = new Uint8Array([
    0x00, 0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00, 0x00, 0x01, 0xe1, 0x00, 0x00, 0x00, 0x00,
  ]);

  const streams: number[] = [];
  languages.forEach((language, index) => {
    const descriptor = language
      ? [0x0a, 0x04, ...[...language].map((character) => character.charCodeAt(0)), 0x00]
      : [];
    streams.push(0x0f, 0xe1, 0x01 + index, 0xf0, descriptor.length, ...descriptor);
  });
  const sectionLength = 13 + streams.length;
  const pmt = new Uint8Array([
    0x00,
    0x02,
    0xb0 | ((sectionLength >> 8) & 0x0f),
    sectionLength & 0xff,
    0x00,
    0x01,
    0xc1,
    0x00,
    0x00,
    0xe1,
    0x00,
    0xf0,
    0x00,
    ...streams,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
  return concat(tsPacket(0, pat, true), tsPacket(pmtPid, pmt, true));
}

describe("detected audio languages", () => {
  it("reads the primary and all declared languages from a TS PMT", () => {
    expect(detectAudioFromBytes(tsWithAudioLanguages("hin", "eng", "jpn"))).toEqual({
      languages: ["hi", "en", "ja"],
      primary: "hi",
      source: "ts",
    });
  });

  it("reads MP4 audio track languages", () => {
    expect(detectAudioFromBytes(mp4WithAudioLanguage("hin", "eng"))).toEqual({
      languages: ["hi", "en"],
      primary: "hi",
      source: "mp4",
    });
  });

  it("rejects streams whose primary audio is not English or the title's own language", () => {
    const hindi = { language: "unknown" as const, tracks: [], primaryLanguage: "hi" };
    const english = { language: "en" as const, tracks: [], primaryLanguage: "en" };
    const japanese = { language: "unknown" as const, tracks: [], primaryLanguage: "ja" };
    const unknown = { language: "unknown" as const, tracks: [] };

    expect(isAllowedAudioProof(hindi, "en")).toBe(false);
    expect(isAllowedAudioProof(hindi, "ja")).toBe(false);
    expect(isAllowedAudioProof(english, "en")).toBe(true);
    expect(isAllowedAudioProof(english, "ja")).toBe(true);
    expect(isAllowedAudioProof(japanese, "ja")).toBe(true);
    expect(isAllowedAudioProof(japanese, "en")).toBe(false);
    expect(isAllowedAudioProof(unknown, "ja")).toBe(true);
    expect(isAllowedAudioProof(unknown, "en")).toBe(false);
    expect(isAllowedAudioProof(null, "en")).toBe(false);
  });

  it("does not let an English scraper label override detected Hindi audio", async () => {
    const manifest = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nvideo.m3u8";
    const fetcher = vi.fn().mockResolvedValue(new Response(manifest, { status: 200 }));
    const detected = detectAudioFromBytes(tsWithAudioLanguages("hin", "eng", "jpn"));
    const stream = asStream({ type: "hls", playlist: "https://media.example/master.m3u8", audioLanguage: "en" });
    const proof = await verifyEnglishAudio(stream, fetcher, "ja", detected);

    expect(proof).toEqual({
      language: "unknown",
      tracks: [],
      primaryLanguage: "hi",
      audioLanguages: ["hi", "en", "ja"],
    });
    expect(isAllowedAudioProof(proof, "en")).toBe(false);
    expect(isAllowedAudioProof(proof, "ja")).toBe(false);
  });

  it("accepts detected English and Japanese-original audio for the right titles", async () => {
    const manifest = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nvideo.m3u8";
    const fetcher = vi.fn().mockResolvedValue(new Response(manifest, { status: 200 }));
    const stream = asStream({ type: "hls", playlist: "https://media.example/master.m3u8" });
    const english = detectAudioFromBytes(tsWithAudioLanguages("eng", "hin"));
    const japanese = detectAudioFromBytes(tsWithAudioLanguages("jpn", "eng"));

    expect(await verifyEnglishAudio(stream, fetcher, "en", english)).toEqual({
      language: "en",
      tracks: [],
      primaryLanguage: "en",
      audioLanguages: ["en", "hi"],
    });
    const japaneseProof = await verifyEnglishAudio(stream, fetcher, "ja", japanese);
    expect(japaneseProof).toEqual({
      language: "unknown",
      tracks: [],
      primaryLanguage: "ja",
      audioLanguages: ["ja", "en"],
    });
    expect(isAllowedAudioProof(japaneseProof, "ja")).toBe(true);
    expect(isAllowedAudioProof(japaneseProof, "en")).toBe(false);
  });
});

describe("English audio verification", () => {
  it("reads only English tracks in audio groups referenced by an HLS variant", () => {
    const manifest = [
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="English",LANGUAGE="en",URI="audio-en.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="Japanese",LANGUAGE="ja",URI="audio-ja.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="main"',
      "video.m3u8",
    ].join("\n");

    expect(parseHlsAudioTracks(manifest)).toEqual([{ id: "0", language: "en", label: "English", url: "audio-en.m3u8" }]);
  });

  it("rejects HLS playlists without explicit English audio metadata", () => {
    const foreignManifest = [
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="Japanese",LANGUAGE="ja",URI="audio-ja.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="main"',
      "video.m3u8",
    ].join("\n");
    const unreferencedEnglishManifest = [
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="unused",NAME="English",LANGUAGE="en",URI="audio-en.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000',
      "video.m3u8",
    ].join("\n");

    expect(parseHlsAudioTracks(foreignManifest)).toEqual([]);
    expect(parseHlsAudioTracks(unreferencedEnglishManifest)).toEqual([]);
  });

  it("accepts explicit English stream metadata and rejects foreign, mixed, or unknown metadata", async () => {
    const fetcher = vi.fn();
    const english = asStream({ type: "file", audioLanguage: "en", qualities: {} });
    const foreign = asStream({ type: "file", audioLanguage: "ja", qualities: {} });
    const unknown = asStream({ type: "file", qualities: {} });
    const mixed = asStream({
      type: "file",
      audioTracks: [{ language: "en", name: "English" }, { language: "ja", name: "Japanese" }],
      qualities: {},
    });

    expect(await verifyEnglishAudio(english, fetcher)).toEqual({ language: "en", tracks: [] });
    expect(await verifyEnglishAudio(foreign, fetcher)).toBeNull();
    expect(await verifyEnglishAudio(unknown, fetcher)).toEqual({ language: "unknown", tracks: [] });
    expect(await verifyEnglishAudio(mixed, fetcher)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not let an English HLS label override a declared foreign language", async () => {
    const manifest = [
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="English",LANGUAGE="ja",URI="audio.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="main"',
      "video.m3u8",
    ].join("\n");
    const fetcher = vi.fn().mockResolvedValue(new Response(manifest, { status: 200 }));
    const stream = asStream({ type: "hls", playlist: "https://media.example/master.m3u8", audioLanguage: "en" });

    expect(await verifyEnglishAudio(stream, fetcher)).toBeNull();
  });

  it("keeps muxed HLS streams playable when the manifest has no audio-language metadata", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nvideo.m3u8", { status: 200 }),
    );
    const stream = asStream({ type: "hls", playlist: "https://media.example/master.m3u8" });

    expect(await verifyEnglishAudio(stream, fetcher)).toEqual({ language: "unknown", tracks: [] });
    expect(await verifyEnglishAudio(stream, fetcher, "en")).toEqual({ language: "en", tracks: [] });
    expect(await verifyEnglishAudio(stream, fetcher, "fr")).toEqual({ language: "unknown", tracks: [] });
  });

  it("keeps original-language audio for titles whose original language is not English", async () => {
    const foreignManifest = [
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="Japanese",LANGUAGE="ja",URI="audio-ja.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="main"',
      "video.m3u8",
    ].join("\n");
    const fetcher = vi.fn().mockImplementation(async () => new Response(foreignManifest, { status: 200 }));
    const stream = asStream({ type: "hls", playlist: "https://media.example/master.m3u8" });
    const explicitForeign = asStream({
      type: "file",
      audioTracks: [{ language: "ja", name: "Japanese" }],
      qualities: {},
    });

    expect(await verifyEnglishAudio(stream, fetcher, "ja")).toEqual({ language: "unknown", tracks: [] });
    expect(await verifyEnglishAudio(stream, fetcher, "en")).toBeNull();
    expect(await verifyEnglishAudio(explicitForeign, vi.fn(), "ja")).toEqual({ language: "unknown", tracks: [] });
    expect(await verifyEnglishAudio(explicitForeign, vi.fn(), "en")).toBeNull();
  });

  it("uses English original-language metadata only for untagged audio", async () => {
    const unknown = asStream({ type: "file", qualities: {} });
    const foreign = asStream({ type: "file", audioLanguage: "ja", qualities: {} });
    const fetcher = vi.fn();

    expect(await verifyEnglishAudio(unknown, fetcher, "en")).toEqual({ language: "en", tracks: [] });
    expect(await verifyEnglishAudio(unknown, fetcher, "ja")).toEqual({ language: "unknown", tracks: [] });
    expect(await verifyEnglishAudio(foreign, fetcher, "en")).toBeNull();
  });

  it("reads every ISO-639 audio track in MP4 metadata, including unknown tracks", () => {
    expect(parseMp4AudioTracks(mp4WithAudioLanguage("eng"))).toEqual([{ id: "1", language: "eng" }]);
    expect(parseMp4AudioTracks(mp4WithAudioLanguage("jpn"))).toEqual([{ id: "1", language: "jpn" }]);
    expect(parseMp4AudioTracks(mp4WithAudioLanguage("und"))).toEqual([{ id: "1", language: "und" }]);
    expect(parseMp4AudioTracks(mp4WithAudioLanguage("eng", "jpn"))).toEqual([
      { id: "1", language: "eng" },
      { id: "2", language: "jpn" },
    ]);
  });

  it("rejects file metadata that conflicts with an explicit English claim", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(mp4WithAudioLanguage("eng", "jpn"), { status: 200 }));
    const stream = asStream({
      type: "file",
      audioLanguage: "en",
      qualities: { "720": { type: "mp4", url: "https://media.example/video.mp4" } },
    });

    expect(await verifyEnglishAudio(stream, fetcher)).toBeNull();
  });
});
