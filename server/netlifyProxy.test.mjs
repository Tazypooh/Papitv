// @vitest-environment node
import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import proxy from "../netlify/functions/proxy.mjs";
import edgeProxy, { config as edgeProxyConfig } from "../netlify/edge-functions/proxy.mjs";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Netlify routing", () => {
  it("routes the proxy before the SPA fallback", async () => {
    const redirects = await readFile(new URL("../public/_redirects", import.meta.url), "utf8");
    const rules = redirects.split(/\r?\n/).map((rule) => rule.trim());
    const proxyRule = rules.indexOf("/proxy /.netlify/functions/proxy 200");
    const appFallbackRule = rules.indexOf("/* /index.html 200");

    expect(proxyRule).toBeGreaterThanOrEqual(0);
    expect(appFallbackRule).toBeGreaterThan(proxyRule);
  });
});

describe("Netlify proxy function", () => {
  it("exposes a no-cache health check without contacting an upstream", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await proxy(new Request("https://papi-tv.netlify.app/proxy?health=1"));

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ ok: true, service: "papi-tv-proxy" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards POST bodies and playback headers, and preserves ranged responses", async () => {
    const fetchMock = vi.fn(async () => new Response("partial", {
      status: 206,
      headers: { "Content-Range": "bytes 0-6/20", "Content-Type": "video/mp4" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const destination = "https://media.example/api/resolve";
    const request = new Request(`https://papi-tv.netlify.app/proxy?destination=${encodeURIComponent(destination)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Referer": "https://provider.example/watch", Range: "bytes=0-6" },
      body: JSON.stringify({ episode: 1 }),
    });

    const response = await proxy(request);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe(destination);
    expect(options.method).toBe("POST");
    expect(new TextDecoder().decode(options.body)).toBe(JSON.stringify({ episode: 1 }));
    expect(new Headers(options.headers).get("referer")).toBe("https://provider.example/watch");
    expect(new Headers(options.headers).get("range")).toBe("bytes=0-6");
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-6/20");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("rewrites HLS segment URLs back through the deployed site origin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      url: "https://cdn.example/hls/master.m3u8",
      headers: new Headers({ "Content-Type": "application/vnd.apple.mpegurl" }),
      text: async () => "#EXTM3U\nsegment.ts\n",
      body: null,
    })));
    const destination = "https://origin.example/master.m3u8";
    const request = new Request(
      `https://papi-tv.netlify.app/proxy?destination=${encodeURIComponent(destination)}&rewrite=m3u8`,
    );

    const response = await proxy(request);
    const manifest = await response.text();

    expect(response.status).toBe(200);
    expect(manifest).toContain("https://papi-tv.netlify.app/proxy?destination=https%3A%2F%2Fcdn.example%2Fhls%2Fsegment.ts");
  });

  it("keeps the stream cookie on rewritten HLS segment URLs", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      url: "https://cdn.example/hls/master.m3u8",
      headers: new Headers({ "Content-Type": "application/vnd.apple.mpegurl" }),
      text: async () => "#EXTM3U\nsegment.ts\n",
      body: null,
    }));
    vi.stubGlobal("fetch", fetchMock);
    const destination = "https://origin.example/master.m3u8";
    const request = new Request(
      `https://papi-tv.netlify.app/proxy?destination=${encodeURIComponent(destination)}&rewrite=m3u8&cookie=${encodeURIComponent("Edge-Cache-Cookie=abc")}`,
    );

    const response = await proxy(request);
    const manifest = await response.text();

    expect(new Headers(fetchMock.mock.calls[0][1].headers).get("cookie")).toBe("Edge-Cache-Cookie=abc");
    expect(manifest).toContain("cookie=Edge-Cache-Cookie%3Dabc");
  });

  it("returns base64 payloads for binary API replies, including through an unwrapped inner proxy URL", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      url: "https://api.example/g",
      headers: new Headers({ "Content-Type": "application/octet-stream" }),
      arrayBuffer: async () => Uint8Array.from([0, 1, 2, 253, 254, 255]).buffer,
      body: null,
    }));
    vi.stubGlobal("fetch", fetchMock);
    const inner = `https://papi-tv.netlify.app/proxy?destination=${encodeURIComponent("https://api.example/g")}&b64=1`;
    const request = new Request(`https://papi-tv.netlify.app/proxy?destination=${encodeURIComponent(inner)}`);

    const response = await proxy(request);

    expect(fetchMock.mock.calls[0][0]).toBe("https://api.example/g");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    await expect(response.text()).resolves.toBe("AAEC/f7/");
  });

  it("returns CORS-readable errors when upstream fetch fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("network unavailable");
    }));
    const destination = "https://unavailable.example/video.m3u8";
    const request = new Request(`https://papi-tv.netlify.app/proxy?destination=${encodeURIComponent(destination)}`);

    const response = await proxy(request);

    expect(response.status).toBe(502);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    await expect(response.text()).resolves.toBe("proxy upstream error");
  });

  it("rejects non-HTTP destinations before fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const request = new Request("https://papi-tv.netlify.app/proxy?destination=file%3A%2F%2F%2Fetc%2Fpasswd");

    const response = await proxy(request);

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Netlify edge proxy", () => {
  it("serves the same health check from the edge function", async () => {
    expect(edgeProxyConfig).toEqual({ path: ["/edge-proxy", "/proxy", "/stream.m3u8", "/stream.mp4"] });
    const response = await edgeProxy(new Request("https://papi-tv.netlify.app/edge-proxy?health=1"));

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    await expect(response.json()).resolves.toEqual({ ok: true, service: "papi-tv-proxy" });
  });

  it("keeps rewritten HLS children on the edge path when served by the edge function", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      url: "https://lightspeed.st/hls/abc/master.m3u8",
      headers: new Headers({ "Content-Type": "application/vnd.apple.mpegurl" }),
      text: async () => "#EXTM3U\n360p/playlist.m3u8\n",
      body: null,
    })));
    const destination = "https://lightspeed.st/hls/abc/master.m3u8";
    const request = new Request(
      `https://papi-tv.netlify.app/edge-proxy?destination=${encodeURIComponent(destination)}&rewrite=m3u8&referer=${encodeURIComponent("https://cinejoy.pk/")}&origin=${encodeURIComponent("https://cinejoy.pk")}`,
    );

    const response = await edgeProxy(request);
    const manifest = await response.text();

    expect(manifest).toContain(
      "https://papi-tv.netlify.app/edge-proxy?destination=https%3A%2F%2Flightspeed.st%2Fhls%2Fabc%2F360p%2Fplaylist.m3u8",
    );
    expect(manifest).toContain("rewrite=m3u8");
    expect(manifest).toContain("referer=https%3A%2F%2Fcinejoy.pk%2F");
  });
});
