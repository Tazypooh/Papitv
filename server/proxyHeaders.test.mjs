import { describe, expect, it } from "vitest";

import {
  applyProxyQueryHeaders,
  mapProxyRequestHeaders,
  mapProxyResponseHeaders,
  unwrapProxyDestination,
} from "./proxyHeaders.mjs";

describe("mapProxyRequestHeaders", () => {
  it("restores the provider fetcher's custom header names for upstream requests", () => {
    // Plain lowercase map: jsdom's Headers strips Range as a forbidden name.
    const headers = {
      range: "bytes=0-1",
      "x-cookie": "session=abc",
      "x-origin": "https://provider.example",
      "x-referer": "https://provider.example/watch",
      "x-user-agent": "Provider browser",
      "x-token": "proxy-token",
      "x-playback-environment": "standard",
      "x-wp-nonce": "nonce123",
      "x-csrf-token": "csrf123",
      "x-requested-with": "XMLHttpRequest",
      "x-stream-ticket": "ticket123",
    };

    expect(mapProxyRequestHeaders(headers)).toEqual({
      range: "bytes=0-1",
      "x-token": "proxy-token",
      "x-playback-environment": "standard",
      "x-wp-nonce": "nonce123",
      "x-csrf-token": "csrf123",
      "x-requested-with": "XMLHttpRequest",
      "x-stream-ticket": "ticket123",
      cookie: "session=abc",
      referer: "https://provider.example/watch",
      origin: "https://provider.example",
      "user-agent": "Provider browser",
    });
  });
});

describe("applyProxyQueryHeaders", () => {
  it("allows a stream URL to override the referer and origin used for its upstream request", () => {
    const params = new URLSearchParams({
      referer: "https://vidlink.pro/movie/550",
      origin: "https://vidlink.pro",
      "user-agent": "Playback browser",
      cookie: "Edge-Cache-Cookie=abc",
      ignored: "value",
    });

    expect(applyProxyQueryHeaders({ range: "bytes=0-1" }, params)).toEqual({
      range: "bytes=0-1",
      referer: "https://vidlink.pro/movie/550",
      origin: "https://vidlink.pro",
      "user-agent": "Playback browser",
      cookie: "Edge-Cache-Cookie=abc",
    });
  });

  it("applies arbitrary encoded provider headers and skips hop-by-hop names", () => {
    const payload = Buffer.from(
      JSON.stringify({
        "X-Player-Key": "provider-key",
        "x-custom-header": "value",
        host: "evil.example",
        "content-length": "10",
      }),
    )
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const params = new URLSearchParams({ headers: payload, referer: "https://player.example/" });

    expect(applyProxyQueryHeaders({}, params)).toEqual({
      "x-player-key": "provider-key",
      "x-custom-header": "value",
      referer: "https://player.example/",
    });
  });
});

describe("unwrapProxyDestination", () => {
  it("unwraps a proxy URL that was passed back through the proxy", () => {
    const inner = "https://movie-web.example/proxy?destination=https%3A%2F%2Fcdn.example%2Fvideo.mp4&rewrite=m3u8";
    const unwrapped = unwrapProxyDestination(inner, "movie-web.example");

    expect(unwrapped.destination).toBe("https://cdn.example/video.mp4");
    expect(unwrapped.query.get("rewrite")).toBe("m3u8");
  });

  it("leaves external destinations alone", () => {
    expect(unwrapProxyDestination("https://cdn.example/video.mp4", "movie-web.example")).toEqual({
      destination: "https://cdn.example/video.mp4",
      query: null,
    });
  });
});

describe("mapProxyResponseHeaders", () => {
  it("exposes provider cookie and final-URL headers while dropping hop-by-hop headers", () => {
    const headers = new Headers({
      "Content-Type": "application/vnd.apple.mpegurl",
      "Set-Cookie": "session=abc; Path=/",
      "Content-Length": "12",
      Connection: "keep-alive",
    });

    expect(mapProxyResponseHeaders(headers, "https://cdn.example/final.m3u8")).toEqual({
      "content-type": "application/vnd.apple.mpegurl",
      "x-set-cookie": "session=abc; Path=/",
      "x-final-destination": "https://cdn.example/final.m3u8",
    });
  });
});
