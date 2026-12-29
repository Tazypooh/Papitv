import type { Stream } from "@movie-web/providers";
import { describe, expect, it, vi } from "vitest";

import { checkStream, STREAM_UNAVAILABLE } from "./checkStream";

const hls = { type: "hls", playlist: "https://example.org/movie/master.m3u8", audioLanguage: "en" } as unknown as Stream;
const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=10000\nlow/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=20000\nhigh/index.m3u8";
const media = "#EXTM3U\n#EXTINF:6,\nfirst.ts\n#EXT-X-ENDLIST";

describe("media startup checks", () => {
  it("follows relative variants and samples a fragment, not just the playlist", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(master)).mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(media)).mockResolvedValueOnce(new Response(new Uint8Array(512), { status: 206 }));
    await expect(checkStream(hls, "en", fetcher)).resolves.toEqual({ language: "en", tracks: [] });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "https://example.org/movie/master.m3u8", "https://example.org/movie/low/index.m3u8",
      "https://example.org/movie/high/index.m3u8", "https://example.org/movie/high/first.ts",
    ]);
    expect(fetcher.mock.calls[3][1].headers.Range).toBe("bytes=0-65535");
    expect(fetcher.mock.calls.every(([, init]) => init.credentials !== "omit")).toBe(true);
  });

  it.each([new Response("<html>blocked</html>"), new Response("Not found", { status: 404 }), new Response(null), new Response("Removed")])(
    "does not pass through an error response just because the title is English", async (response) => {
      const fetcher = vi.fn().mockResolvedValueOnce(new Response(media)).mockResolvedValueOnce(response);
      await expect(checkStream(hls, "en", fetcher)).resolves.toBe(STREAM_UNAVAILABLE);
    },
  );

  it("rejects fake 200 fragment responses even without an error content type", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(media)).mockResolvedValueOnce(new Response("WRONG HASH!"));
    await expect(checkStream(hls, "en", fetcher)).resolves.toBe(STREAM_UNAVAILABLE);
  });

  it("retries a fragment without Range when the CDN answers Range with an empty body", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(media))
      .mockResolvedValueOnce(new Response("", { status: 200, headers: { "content-type": "text/plain" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(512), { status: 200 }));
    await expect(checkStream(hls, "en", fetcher)).resolves.toEqual({ language: "en", tracks: [] });
    expect(fetcher.mock.calls[1][1].headers.Range).toBe("bytes=0-65535");
    expect(fetcher.mock.calls[2][1].headers).toEqual({});
  });

  it("rejects empty files and error pages instead of assuming MP4", async () => {
    const file = { type: "file", qualities: { unknown: { type: "mp4", url: "https://example.org/file" } } } as Stream;
    await expect(checkStream(file, "en", async () => new Response("{\"error\":true}"))).resolves.toBe(STREAM_UNAVAILABLE);
    await expect(checkStream({ ...file, qualities: {} } as Stream, "en")).resolves.toBe(STREAM_UNAVAILABLE);
  });

  it("rejects a placeholder image handed back instead of a video segment", async () => {
    const webp = new Uint8Array(72);
    webp.set([0x52, 0x49, 0x46, 0x46], 0);
    webp.set([0x57, 0x45, 0x42, 0x50], 8);
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(media)).mockResolvedValueOnce(new Response(webp));
    await expect(checkStream(hls, "en", fetcher)).resolves.toBe(STREAM_UNAVAILABLE);
  });

  it("accepts a real fragment served with an image content type", async () => {
    // Stream CDNs often serve fMP4 fragments from .jpg URLs that answer image/jpeg.
    const segment = new Uint8Array(512);
    segment.set([0x00, 0x00, 0x00, 0x18], 0);
    segment.set([0x6d, 0x6f, 0x6f, 0x66], 4);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(media))
      .mockResolvedValueOnce(new Response(segment, { headers: { "content-type": "image/jpeg" } }));
    await expect(checkStream(hls, "en", fetcher)).resolves.toEqual({ language: "en", tracks: [] });
  });

  it("rejects a video stream that carries no audio track", async () => {
    // A single MPEG-TS packet pair: PAT pointing at PMT 256, PMT listing only video.
    const packet = (pid: number, payload: number[]) => {
      const bytes = new Uint8Array(188);
      bytes[0] = 0x47;
      bytes[1] = 0x40 | ((pid >> 8) & 0x1f);
      bytes[2] = pid & 0xff;
      bytes[3] = 0x10;
      bytes[4] = 0;
      bytes.set(payload, 5);
      return bytes;
    };
    const pat = [0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00, 0x00, 0x01, 0xe1, 0x00, 0x00, 0x00, 0x00];
    const pmt = [0x02, 0xb0, 0x12, 0x00, 0x01, 0xc1, 0x00, 0x00, 0xe1, 0x01, 0xf0, 0x00, 0x1b, 0xe1, 0x01, 0xf0, 0x00, 0x00];
    const segment = new Uint8Array(376);
    segment.set(packet(0, pat), 0);
    segment.set(packet(256, pmt), 188);
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(media)).mockResolvedValueOnce(new Response(segment));
    await expect(checkStream(hls, "en", fetcher)).resolves.toBe(STREAM_UNAVAILABLE);

    const withAudioPmt = [0x02, 0xb0, 0x17, 0x00, 0x01, 0xc1, 0x00, 0x00, 0xe1, 0x01, 0xf0, 0x00, 0x1b, 0xe1, 0x01, 0xf0, 0x00, 0x0f, 0xe1, 0x02, 0xf0, 0x00, 0x00];
    const withAudio = new Uint8Array(376);
    withAudio.set(packet(0, pat), 0);
    withAudio.set(packet(256, withAudioPmt), 188);
    const okFetcher = vi.fn().mockResolvedValueOnce(new Response(media)).mockResolvedValueOnce(new Response(withAudio));
    await expect(checkStream(hls, "en", okFetcher)).resolves.toEqual({ language: "en", tracks: [] });
  });

  it("aborts an unresponsive stream", async () => {
    vi.useFakeTimers();
    try {
      const result = checkStream(hls, "en", (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }));
      await vi.advanceTimersByTimeAsync(8000);
      await expect(result).resolves.toBe(STREAM_UNAVAILABLE);
    } finally {
      vi.useRealTimers();
    }
  });
});
