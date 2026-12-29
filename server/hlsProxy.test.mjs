import { describe, expect, it } from "vitest";

import { rewriteHlsManifest } from "./hlsProxy.mjs";

describe("rewriteHlsManifest", () => {
  it("rewrites relative, absolute, and URI attribute entries through the proxy", () => {
    const manifest = [
      "#EXTM3U",
      '#EXT-X-MAP:URI="init.mp4"',
      "#EXTINF:6,",
      "seg-1.ts",
      "#EXTINF:6,",
      "https://cdn.example/seg-2.ts?token=abc",
      "",
    ].join("\n");

    const output = rewriteHlsManifest(
      manifest,
      "https://origin.example/path/index.m3u8",
      "https://app.example",
      "https://origin.example/",
      "https://origin.example",
      "Edge-Cache-Cookie=abc",
    );
    const lines = output.split("\n");

    expect(lines[0]).toBe("#EXTM3U");
    expect(lines[1]).toContain('URI="https://app.example/proxy?destination=https%3A%2F%2Forigin.example%2Fpath%2Finit.mp4');
    expect(lines[1]).toContain("referer=https%3A%2F%2Forigin.example%2F");
    expect(lines[1]).toContain("origin=https%3A%2F%2Forigin.example");
    expect(lines[1]).toContain("cookie=Edge-Cache-Cookie%3Dabc");
    expect(lines[3]).toContain(
      'destination=https%3A%2F%2Forigin.example%2Fpath%2Fseg-1.ts',
    );
    expect(lines[5]).toContain(
      "destination=https%3A%2F%2Fcdn.example%2Fseg-2.ts%3Ftoken%3Dabc",
    );
  });

  it("keeps upstream user-agent on child requests", () => {
    const manifest = ["#EXTM3U", "#EXTINF:6,", "seg.ts", ""].join("\n");
    const output = rewriteHlsManifest(
      manifest,
      "https://origin.example/path/index.m3u8",
      "https://app.example",
      "https://origin.example/",
      "",
      "",
      undefined,
      "Android player",
    );
    expect(output.split("\n")[2]).toContain("user-agent=Android+player");
  });

  it("routes nested playlists through the .m3u8 stream path with rewrite", () => {
    const manifest = ["#EXTM3U", "#EXT-X-STREAM-INF:BANDWIDTH=800000", "720p/index.m3u8", ""].join("\n");
    const output = rewriteHlsManifest(
      manifest,
      "https://origin.example/path/master.m3u8",
      "https://app.example",
      "https://origin.example/",
      "https://origin.example",
      "Edge-Cache-Cookie=abc",
    );
    const line = output.split("\n")[2];

    expect(line).toContain("https://app.example/stream.m3u8?destination=");
    expect(line).toContain("destination=https%3A%2F%2Forigin.example%2Fpath%2F720p%2Findex.m3u8");
    expect(line).toContain("rewrite=m3u8");
    expect(line).toContain("cookie=Edge-Cache-Cookie%3Dabc");
  });

  it("rewrites master variants even when the variant URLs have non-m3u8 extensions", () => {
    const manifest = [
      "#EXTM3U",
      "#EXT-X-STREAM-INF:BANDWIDTH=1167526,RESOLUTION=1920x1080",
      "1080p/nut-1.txt",
      '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=119652,URI="1080p/nut-i-1.txt"',
      "",
    ].join("\n");
    const output = rewriteHlsManifest(
      manifest,
      "https://s-91.megavid.se/i/abc/s/deeznuts.txt",
      "https://app.example",
      "https://animex.one/",
      "",
      "",
    );
    const lines = output.split("\n");

    expect(lines[2]).toContain("https://app.example/stream.m3u8?destination=");
    expect(lines[2]).toContain("destination=https%3A%2F%2Fs-91.megavid.se%2Fi%2Fabc%2Fs%2F1080p%2Fnut-1.txt");
    expect(lines[2]).toContain("rewrite=m3u8");
    expect(lines[3]).toContain('URI="https://app.example/stream.m3u8?destination=');
    expect(lines[3]).toContain("nut-i-1.txt");
    expect(lines[3]).toContain("rewrite=m3u8");
  });

  it("keeps media-playlist entries on the plain file proxy even without extensions", () => {
    const manifest = ["#EXTM3U", "#EXT-X-TARGETDURATION:8", "#EXTINF:8,", "seg-1", "#EXTINF:8,", "seg-2.ts", ""].join("\n");
    const output = rewriteHlsManifest(
      manifest,
      "https://origin.example/path/1080p/nut-1.txt",
      "https://app.example",
      "https://animex.one/",
      "",
      "",
    );
    const lines = output.split("\n");

    expect(lines[3]).toContain("https://app.example/proxy?destination=");
    expect(lines[3]).toContain("destination=https%3A%2F%2Forigin.example%2Fpath%2F1080p%2Fseg-1");
    expect(lines[3]).not.toContain("rewrite=m3u8");
    expect(lines[5]).not.toContain("rewrite=m3u8");
  });

  it("keeps key and init-map URI attributes on the file proxy inside a master playlist", () => {
    const manifest = [
      "#EXTM3U",
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXT-X-MAP:URI="init.mp4"',
      "#EXT-X-STREAM-INF:BANDWIDTH=800000",
      "variant.txt",
      "",
    ].join("\n");
    const output = rewriteHlsManifest(manifest, "https://origin.example/master.m3u8", "https://app.example", "", "", "");
    const lines = output.split("\n");

    expect(lines[1]).toContain('URI="https://app.example/proxy?destination=');
    expect(lines[1]).not.toContain("rewrite=m3u8");
    expect(lines[2]).toContain('URI="https://app.example/proxy?destination=');
    expect(lines[2]).not.toContain("rewrite=m3u8");
    expect(lines[4]).toContain("https://app.example/stream.m3u8?destination=");
    expect(lines[4]).toContain("rewrite=m3u8");
  });
});
