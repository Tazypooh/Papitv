import type { DefaultedFetcherOptions, Fetcher, FetcherResponse } from "@movie-web/providers";
import { describe, expect, it, vi } from "vitest";

import {
  makeAudioVerificationFetcher,
  makeFallbackFetcher,
  makeLoadBalancedSimpleProxyFetcher,
  makeSlowProxyFetcher,
} from "@/backend/providers/fetchers";

function makeResponse(url: string, body: string): FetcherResponse<string> {
  return { body, finalUrl: url, headers: new Headers(), statusCode: 200 };
}

function makeOptions(): DefaultedFetcherOptions {
  return { method: "GET", headers: { Accept: "application/json" }, query: {}, readHeaders: [] };
}

describe("audio verification fetcher", () => {
  it("retries blocked stream metadata requests through the configured proxy", async () => {
    const directError = new TypeError("CORS blocked");
    const directFetcher = vi.fn(async () => {
      throw directError;
    });
    const proxyFetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("metadata", { status: 200 }));
    const options = { headers: { Range: "bytes=0-1023" } };
    const fetcher = makeAudioVerificationFetcher(directFetcher, () => "https://proxy.example/proxy?worker=1", proxyFetcher);

    await expect(fetcher("https://media.example/video.mp4", options)).resolves.toMatchObject({ ok: true });

    const proxyUrl = new URL(proxyFetcher.mock.calls[0][0] as string);
    expect(proxyUrl.searchParams.get("destination")).toBe("https://media.example/video.mp4");
    expect(proxyUrl.searchParams.get("worker")).toBe("1");
    expect(proxyFetcher).toHaveBeenCalledWith(proxyUrl.toString(), options);
  });

  it("asks the proxy to rewrite HLS manifests when a direct manifest fetch is blocked", async () => {
    const directFetcher = vi.fn(async () => { throw new TypeError("CORS blocked"); });
    const proxyFetcher = vi.fn(async (_url: RequestInfo | URL) => new Response("#EXTM3U\n#EXTINF:6,\npart.ts", { status: 200 }));
    const fetcher = makeAudioVerificationFetcher(directFetcher, () => "https://app.example/proxy", proxyFetcher);

    await fetcher("https://cdn.example/movie/master.m3u8?token=x");

    const proxyUrl = new URL(proxyFetcher.mock.calls[0][0] as string);
    expect(proxyUrl.searchParams.get("destination")).toBe("https://cdn.example/movie/master.m3u8?token=x");
    expect(proxyUrl.searchParams.get("rewrite")).toBe("m3u8");
  });

  it("uses the proxy when the direct request returns an error status", async () => {
    const directFetcher = vi.fn(async () => new Response(null, { status: 403 }));
    const proxyFetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("metadata", { status: 200 }));
    const fetcher = makeAudioVerificationFetcher(directFetcher, () => "https://proxy.example/proxy", proxyFetcher);

    await expect(fetcher("https://media.example/manifest.m3u8")).resolves.toMatchObject({ ok: true });
  });

  it("retries MP4 range checks when the origin ignores the range header", async () => {
    const directFetcher = vi.fn(async () => new Response("full file", { status: 200 }));
    const proxyFetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("partial file", { status: 206 }));
    const fetcher = makeAudioVerificationFetcher(directFetcher, () => "https://proxy.example/proxy", proxyFetcher);
    const options = { headers: { Range: "bytes=0-1023" } };

    await expect(fetcher("https://media.example/video.mp4", options)).resolves.toMatchObject({ status: 206 });
    expect(proxyFetcher).toHaveBeenCalledWith(expect.any(String), options);
  });
});

describe("simple proxy fetcher", () => {
  it("forwards binary request bodies untouched with an octet-stream content type", async () => {
    const nativeFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("ok", { status: 200, headers: { "content-type": "text/plain" } }),
    );
    const fetcher = makeSlowProxyFetcher("https://proxy.example/proxy", nativeFetch);
    const body = Uint8Array.from([0, 1, 255]);

    await fetcher("https://api.example/g", { method: "POST", headers: {}, body } as any);

    const proxyUrl = new URL(nativeFetch.mock.calls[0][0] as string);
    expect(proxyUrl.searchParams.get("destination")).toBe("https://api.example/g");
    const init = nativeFetch.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.body).toBe(body);
    expect(new Headers(init.headers).get("content-type")).toBe("application/octet-stream");
  });

  it("passes provider-specific headers through the proxy payload", async () => {
    const nativeFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    );
    const fetcher = makeSlowProxyFetcher("https://proxy.example/proxy", nativeFetch);

    await fetcher("https://api.example/stream?source=one", {
      method: "GET",
      headers: { Referer: "https://player.example/", "x-player-key": "secret-key" },
    } as any);

    const proxyUrl = new URL(nativeFetch.mock.calls[0][0] as string);
    expect(proxyUrl.searchParams.get("destination")).toBe("https://api.example/stream?source=one");
    const encoded = proxyUrl.searchParams.get("headers") ?? "";
    const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
    expect(JSON.parse(binary)).toEqual({ "x-player-key": "secret-key" });
  });
});

describe("reader relay on Netlify", () => {
  it("fetches upstreams that block Netlify through the reader relay", async () => {
    vi.stubGlobal("window", { location: { hostname: "papitv.netlify.app" } });
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response('Title: x\n\nURL Source: https://lmscript.xyz/x\n\nMarkdown Content:\n{"ok":true}', { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const fetcher = makeLoadBalancedSimpleProxyFetcher();
      const result = await fetcher("https://lmscript.xyz/v1/shows?id=1", { method: "GET", headers: {} } as any);

      expect(fetchMock).toHaveBeenCalledOnce();
      expect(String(fetchMock.mock.calls[0][0])).toBe("https://r.jina.ai/https://lmscript.xyz/v1/shows?id=1");
      expect(result.body).toBe('{"ok":true}');
      expect(result.statusCode).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("fallback provider fetcher", () => {
  it("returns the direct response without calling the proxy when direct fetch succeeds", async () => {
    const directResponse = makeResponse("https://provider.example", "direct");
    const directFetcher = vi.fn(async () => directResponse) as unknown as Fetcher;
    const proxyFetcher = vi.fn() as unknown as Fetcher;
    const fallbackFetcher = makeFallbackFetcher(directFetcher, proxyFetcher);
    const options = makeOptions();

    await expect(fallbackFetcher("https://provider.example", options)).resolves.toBe(directResponse);
    expect(directFetcher).toHaveBeenCalledWith("https://provider.example", options);
    expect(proxyFetcher).not.toHaveBeenCalled();
  });

  it("retries a failed direct fetch through the proxy", async () => {
    const directFetcher = vi.fn(async () => {
      throw new Error("direct fetch failed");
    }) as unknown as Fetcher;
    const proxyResponse = makeResponse("https://provider.example", "proxy");
    const proxyFetcher = vi.fn(async () => proxyResponse) as unknown as Fetcher;
    const fallbackFetcher = makeFallbackFetcher(directFetcher, proxyFetcher);
    const options = makeOptions();

    await expect(fallbackFetcher("https://provider.example", options)).resolves.toBe(proxyResponse);
    expect(proxyFetcher).toHaveBeenCalledWith("https://provider.example", options);
  });

  it("preserves the direct-fetch error if the proxy retry also fails", async () => {
    const directError = new Error("direct fetch failed");
    const directFetcher = vi.fn(async () => {
      throw directError;
    }) as unknown as Fetcher;
    const proxyFetcher = vi.fn(async () => {
      throw new Error("proxy fetch failed");
    }) as unknown as Fetcher;
    const fallbackFetcher = makeFallbackFetcher(directFetcher, proxyFetcher);

    await expect(fallbackFetcher("https://provider.example", makeOptions())).rejects.toBe(directError);
  });
});
