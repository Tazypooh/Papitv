import { describe, expect, it } from "vitest";

import {
  extractFmp4Audio,
  extractTsAudioElementary,
  parseHlsMediaPlaylist,
  prepareDecodableAudio,
  readTsAudioStreams,
  resolveHlsMediaPlaylist,
  sanitizeAdts,
} from "@/components/player/utils/hlsAudioAnalysis";

function concat(...values: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(values.reduce((length, value) => length + value.length, 0));
  let offset = 0;
  for (const value of values) {
    bytes.set(value, offset);
    offset += value.length;
  }
  return bytes;
}

function tsPacket(pid: number, payload: Uint8Array, pusi: boolean): Uint8Array {
  const packet = new Uint8Array(188).fill(0xff);
  packet[0] = 0x47;
  packet[1] = (pusi ? 0x40 : 0) | ((pid >> 8) & 0x1f);
  packet[2] = pid & 0xff;
  packet[3] = 0x10;
  packet.set(payload.subarray(0, 184), 4);
  return packet;
}

function adtsFrame(payloadLength = 10): Uint8Array {
  const frameLength = 7 + payloadLength;
  return new Uint8Array([
    0xff,
    0xf1,
    0x4c,
    0x80 | ((frameLength >> 11) & 0x03),
    (frameLength >> 3) & 0xff,
    ((frameLength & 0x07) << 5) | 0x1f,
    0xfc,
    ...new Array(payloadLength).fill(0x11),
  ]);
}

function tsWithAdts(...frames: Uint8Array[]): Uint8Array {
  const pmtPid = 0x100;
  const audioPid = 0x101;
  const pat = new Uint8Array([
    0x00, 0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00, 0x00, 0x01, 0xe1, 0x00, 0x00, 0x00, 0x00,
  ]);
  const descriptor = [0x0a, 0x04, 0x65, 0x6e, 0x67, 0x00];
  const stream = [0x0f, 0xe1, audioPid & 0xff, 0xf0, descriptor.length, ...descriptor];
  const sectionLength = 13 + stream.length;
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
    ...stream,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
  const pesHeader = new Uint8Array([0x00, 0x00, 0x01, 0xc0, 0x00, 0x00, 0x80, 0x00, 0x00]);
  const pes = concat(pesHeader, ...frames);
  const chunks: Uint8Array[] = [tsPacket(0, pat, true), tsPacket(pmtPid, pmt, true)];
  for (let offset = 0; offset < pes.length; offset += 184) {
    chunks.push(tsPacket(audioPid, pes.subarray(offset, offset + 184), offset === 0));
  }
  return concat(...chunks);
}

function tsAdaptedPacket(pid: number, payload: Uint8Array, pusi: boolean): Uint8Array {
  const packet = new Uint8Array(188).fill(0xff);
  const adaptationLength = 183 - payload.length;
  packet[0] = 0x47;
  packet[1] = (pusi ? 0x40 : 0) | ((pid >> 8) & 0x1f);
  packet[2] = pid & 0xff;
  packet[3] = 0x30;
  packet[4] = adaptationLength;
  packet[5] = 0x00;
  packet.set(payload, 5 + adaptationLength);
  return packet;
}

// Some muxers (the live VidRock streams among them) pad the short PAT/PMT
// sections with an adaptation field so the payload starts at the end of the
// packet instead of right after the header.
function tsWithAdaptedPsi(...frames: Uint8Array[]): Uint8Array {
  const pmtPid = 0x100;
  const audioPid = 0x101;
  const pat = new Uint8Array([
    0x00, 0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00, 0x00, 0x01, 0xe1, 0x00, 0x00, 0x00, 0x00,
  ]);
  const descriptor = [0x0a, 0x04, 0x65, 0x6e, 0x67, 0x00];
  const stream = [0x0f, 0xe1, audioPid & 0xff, 0xf0, descriptor.length, ...descriptor];
  const sectionLength = 13 + stream.length;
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
    ...stream,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
  const pesHeader = new Uint8Array([0x00, 0x00, 0x01, 0xc0, 0x00, 0x00, 0x80, 0x00, 0x00]);
  const pes = concat(pesHeader, ...frames);
  const chunks: Uint8Array[] = [tsAdaptedPacket(0, pat, true), tsAdaptedPacket(pmtPid, pmt, true)];
  for (let offset = 0; offset < pes.length; offset += 184) {
    chunks.push(tsPacket(audioPid, pes.subarray(offset, offset + 184), offset === 0));
  }
  return concat(...chunks);
}

describe("HLS playlist parsing", () => {
  it("reads media playlist segment timings and map urls", () => {
    const manifest = [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:10",
      '#EXT-X-MAP:URI="init.mp4"',
      "#EXTINF:10.0,",
      "seg1.m4s",
      "#EXTINF:5.5,",
      "seg2.m4s",
      "#EXT-X-ENDLIST",
    ].join("\n");
    const playlist = parseHlsMediaPlaylist(manifest, "https://cdn.example/show/media.m3u8");
    expect(playlist?.segments).toEqual([
      { url: "https://cdn.example/show/seg1.m4s", start: 0, duration: 10, sequence: 0, mapUrl: "https://cdn.example/show/init.mp4" },
      { url: "https://cdn.example/show/seg2.m4s", start: 10, duration: 5.5, sequence: 1, mapUrl: "https://cdn.example/show/init.mp4" },
    ]);
    expect(playlist?.endList).toBe(true);
  });

  it("reads AES-128 keys and byte ranges for single-file segments", () => {
    const manifest = [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:6",
      "#EXT-X-MEDIA-SEQUENCE:42",
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x000102030405060708090a0b0c0d0e0f',
      '#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"',
      "#EXT-X-BYTERANGE:1000@0",
      "#EXTINF:6.0,",
      "media.mp4",
      "#EXT-X-BYTERANGE:2000",
      "#EXTINF:6.0,",
      "media.mp4",
      "#EXT-X-ENDLIST",
    ].join("\n");
    const playlist = parseHlsMediaPlaylist(manifest, "https://cdn.example/show/media.m3u8");
    expect(playlist?.segments[0]).toMatchObject({
      byteRange: { offset: 0, length: 1000 },
      key: {
        uri: "https://cdn.example/show/key.bin",
        iv: "0x000102030405060708090a0b0c0d0e0f",
      },
      mapByteRange: { offset: 0, length: 720 },
      mapUrl: "https://cdn.example/show/init.mp4",
      sequence: 42,
    });
    expect(playlist?.segments[1]).toMatchObject({
      byteRange: { offset: 1000, length: 2000 },
      sequence: 43,
    });
  });

  it("follows the audio rendition of a master playlist", async () => {
    const files: Record<string, string> = {
      "https://cdn.example/master.m3u8": [
        "#EXTM3U",
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="audio/en.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="aud"',
        "video.m3u8",
      ].join("\n"),
      "https://cdn.example/audio/en.m3u8": [
        "#EXTM3U",
        "#EXT-X-TARGETDURATION:6",
        "#EXTINF:6.0,",
        "a1.ts",
        "#EXT-X-ENDLIST",
      ].join("\n"),
    };
    const playlist = await resolveHlsMediaPlaylist("https://cdn.example/master.m3u8", async (url) => files[url] ?? null);
    expect(playlist?.segments.map((segment) => segment.url)).toEqual(["https://cdn.example/audio/a1.ts"]);
  });

  it("picks the preferred language audio rendition when a master lists several", async () => {
    const files: Record<string, string> = {
      "https://cdn.example/master.m3u8": [
        "#EXTM3U",
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi",LANGUAGE="hi",DEFAULT=YES,URI="audio/hi.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="audio/en.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="aud"',
        "video.m3u8",
      ].join("\n"),
      "https://cdn.example/audio/en.m3u8": [
        "#EXTM3U",
        "#EXT-X-TARGETDURATION:6",
        "#EXTINF:6.0,",
        "en.ts",
        "#EXT-X-ENDLIST",
      ].join("\n"),
    };
    const playlist = await resolveHlsMediaPlaylist(
      "https://cdn.example/master.m3u8",
      async (url) => files[url] ?? null,
      "en",
    );
    expect(playlist?.segments.map((segment) => segment.url)).toEqual(["https://cdn.example/audio/en.ts"]);
  });
});

describe("TS audio extraction", () => {
  it("reads the audio stream metadata from the PMT", () => {
    const bytes = tsWithAdts(adtsFrame());
    expect(readTsAudioStreams(bytes)).toEqual([{ pid: 0x101, streamType: 0x0f, language: "en" }]);
  });

  it("reads the audio stream metadata when PAT and PMT packets use adaptation fields", () => {
    const frame = adtsFrame(12);
    const bytes = tsWithAdaptedPsi(frame);
    expect(readTsAudioStreams(bytes)).toEqual([{ pid: 0x101, streamType: 0x0f, language: "en" }]);
    expect(prepareDecodableAudio(bytes, null, "en")).toEqual(frame);
  });

  it("extracts complete ADTS frames from the audio PES packets", () => {
    const first = adtsFrame(12);
    const second = adtsFrame(8);
    const bytes = tsWithAdts(first, second);
    expect(extractTsAudioElementary(bytes, 0x101).subarray(0, first.length)).toEqual(first);
    expect(sanitizeAdts(concat(first, second))).toEqual(concat(first, second));
    expect(prepareDecodableAudio(bytes, null, "en")).toEqual(concat(first, second));
    expect(sanitizeAdts(concat(first, second.subarray(0, 5)))).toEqual(first);
  });

  it("still finds audio when a later segment has no PAT or PMT", () => {
    const frame = adtsFrame(10);
    const pesHeader = new Uint8Array([0x00, 0x00, 0x01, 0xc0, 0x00, 0x00, 0x80, 0x00, 0x00]);
    const pes = concat(pesHeader, frame);
    const chunks: Uint8Array[] = [];
    for (let offset = 0; offset < pes.length; offset += 184) {
      chunks.push(tsPacket(0x101, pes.subarray(offset, offset + 184), offset === 0));
    }
    const bytes = concat(...chunks);
    expect(readTsAudioStreams(bytes)).toEqual([]);
    expect(prepareDecodableAudio(bytes, null, "en")).toEqual(frame);
  });
});

function mp4Box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const payload = concat(...parts);
  const output = new Uint8Array(8 + payload.length);
  new DataView(output.buffer).setUint32(0, output.length);
  for (let index = 0; index < 4; index += 1) output[4 + index] = type.charCodeAt(index);
  output.set(payload, 8);
  return output;
}

function mp4Descriptor(tag: number, payload: Uint8Array): Uint8Array {
  return concat(new Uint8Array([tag, payload.length]), payload);
}

describe("fMP4 audio extraction", () => {
  const sample = new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]);

  function buildInit(): Uint8Array {
    const asc = new Uint8Array([0x12, 0x10]);
    const ascDescriptor = mp4Descriptor(0x05, asc);
    const decoderConfig = concat(
      new Uint8Array([0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      ascDescriptor,
    );
    const esDescriptor = mp4Descriptor(0x03, concat(new Uint8Array([0, 0, 0]), mp4Descriptor(0x04, decoderConfig)));
    const esds = mp4Box("esds", new Uint8Array([0, 0, 0, 0]), esDescriptor);
    const sampleEntry = new Uint8Array(28);
    sampleEntry[7] = 1;
    sampleEntry[17] = 2;
    new DataView(sampleEntry.buffer).setUint32(24, 44100 * 65536);
    const mp4a = mp4Box("mp4a", sampleEntry, esds);
    const stsd = mp4Box("stsd", new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), mp4a);
    const stbl = mp4Box("stbl", stsd);
    const minf = mp4Box("minf", stbl);
    const hdlr = mp4Box(
      "hdlr",
      new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0x73, 0x6f, 0x75, 0x6e, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    );
    const mdhd = mp4Box(
      "mdhd",
      new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0x15, 0xc7, 0, 0]),
    );
    const tkhd = mp4Box("tkhd", new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]));
    const trak = mp4Box("trak", tkhd, mp4Box("mdia", mdhd, hdlr, minf));
    return mp4Box("moov", trak);
  }

  function buildSegment(): Uint8Array {
    const tfhd = mp4Box("tfhd", new Uint8Array([0, 2, 0, 0, 0, 0, 0, 1]));
    const trun = mp4Box(
      "trun",
      new Uint8Array([0, 0, 2, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, sample.length]),
    );
    const moof = mp4Box("moof", mp4Box("traf", tfhd, trun));
    return concat(moof, mp4Box("mdat", sample));
  }

  it("converts fragmented MP4 AAC samples into decodable ADTS frames", () => {
    const result = extractFmp4Audio(buildInit(), buildSegment(), "en");
    expect(result).not.toBeNull();
    expect(Array.from(result!.subarray(0, 7))).toEqual([0xff, 0xf1, 0x50, 0x80, 0x01, 0xbf, 0xfc]);
    expect(result!.subarray(7)).toEqual(sample);
    expect(prepareDecodableAudio(buildSegment(), buildInit(), "en")).toEqual(result);
  });
});
