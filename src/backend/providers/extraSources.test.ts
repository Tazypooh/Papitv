import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { extraSourceInternals } from "@/backend/providers/extraSources";
import { getLocalSources } from "@/backend/providers/providerOverrides";

const vidrockKey = "7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f";
const vidnestPassphrase = "K3p8vQ2mX9rL5wZ0fN7bG1sH4tJ6dC9_y8S3wM1nQ5pL2";

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function hex(bytes: string): Uint8Array {
  const out = new Uint8Array(bytes.length / 2);
  for (let index = 0; index < out.length; index += 1) out[index] = parseInt(bytes.slice(index * 2, index * 2 + 2), 16);
  return out;
}

async function encryptGcm(plain: string, key: Uint8Array): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cryptoKey = await crypto.subtle.importKey("raw", key as unknown as BufferSource, { name: "AES-GCM" }, false, ["encrypt"]);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, new TextEncoder().encode(plain)),
  );
  return base64Url(new Uint8Array([...iv, ...encrypted]));
}

function movieContext(proxiedFetcher: unknown) {
  return {
    media: { type: "movie", tmdbId: "603", title: "The Matrix", releaseYear: 1999 },
    proxiedFetcher,
    progress: vi.fn(),
  } as unknown as Parameters<NonNullable<ReturnType<typeof getLocalSources>[number]["scrapeMovie"]>>[0];
}

function showContext(proxiedFetcher: unknown) {
  return {
    media: {
      type: "show",
      tmdbId: "95479",
      title: "JUJUTSU KAISEN",
      releaseYear: 2020,
      season: { number: 1, title: "Season 1" },
      episode: { number: 1, title: "Ryomen Sukuna" },
    },
    proxiedFetcher,
    progress: vi.fn(),
  } as unknown as Parameters<NonNullable<ReturnType<typeof getLocalSources>[number]["scrapeShow"]>>[0];
}

describe("extra source catalog", () => {
  beforeEach(() => {
    vi.stubGlobal("crypto", webcrypto);
    extraSourceInternals.resetCaches();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps at least 200 uniquely ranked English sources including the new scrapers", () => {
    const sources = getLocalSources();
    expect(sources.length).toBeGreaterThanOrEqual(200);
    expect(new Set(sources.map((source) => source.id)).size).toBe(sources.length);
    expect(new Set(sources.map((source) => source.rank)).size).toBe(sources.length);
    const ids = sources.map((source) => source.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "vidrock-atlas",
        "vidrock-lyra-english",
        "vidnest-beta",
        "vidnest-prime",
        "vidprime-quasar",
        "vidprime-echo",
        "vidprime-flare",
        "kurage-dub",
        "zendub",
        "vice-tv",
        "dailymotion",
        "invidious",
        "tizen-yoru-castle",
        "cb-flixtrz",
        "scout-2embed",
        "scout-vidsrcnet",
        "8stream-720p",
      ]),
    );
    expect(ids).not.toEqual(
      expect.arrayContaining([
        "vidrock-elara-hindi",
        "vidrock-lyra-korean",
        "vidrock-vega-ukrainian",
        "vidrock-elara-ost",
        "kurage-sub",
        "zensub",
        "aniembed",
      ]),
    );
  });

  it("decrypts VidRock provider URLs and pins audio language sources", async () => {
    const encrypted = await encryptGcm("https://cdn.example/matrix/master.m3u8", hex(vidrockKey));
    const proxiedFetcher = vi.fn(async () => ({
      Lyra: { url: encrypted, language: "English", type: "hls" },
    }));
    const source = getLocalSources().find((entry) => entry.id === "vidrock-lyra-english");
    if (!source?.scrapeMovie) throw new Error("VidRock Lyra English source is missing");

    const output = await source.scrapeMovie(movieContext(proxiedFetcher));
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("VidRock stream is not HLS");
    const playlist = new URL(stream.playlist);
    expect(playlist.searchParams.get("destination")).toBe("https://cdn.example/matrix/master.m3u8");
    expect(playlist.searchParams.get("referer")).toBe("https://vidrock.net/");
    expect(playlist.searchParams.get("rewrite")).toBe("m3u8");

    const hindiFetcher = vi.fn(async () => ({
      Lyra: { url: encrypted, language: "Hindi", type: "hls" },
    }));
    extraSourceInternals.resetCaches();
    await expect(source.scrapeMovie(movieContext(hindiFetcher))).rejects.toThrow("Audio language not available");
  });

  it("decrypts VidNest's encrypted reply", async () => {
    const n = "test-nonce";
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${n}|${vidnestPassphrase}`) as unknown as BufferSource,
    );
    const d = await encryptGcm(JSON.stringify({ url: "https://cdn.example/nest/master.m3u8", type: "hls" }), new Uint8Array(digest));
    const decoded = await extraSourceInternals.decryptVidnest({ v: 2, d, n });
    expect(decoded).toMatchObject({ url: "https://cdn.example/nest/master.m3u8" });
    expect(extraSourceInternals.vidrockProviders).toContain("Atlas");
  });

  it("resolves Kurage episodes through the tRPC episode source", async () => {
    const proxiedFetcher = vi.fn(async (url: string) => {
      if (url.includes("graphql.anilist.co")) {
        return { data: { Page: { media: [{ id: 113415, seasonYear: 2020, title: { romaji: "JUJUTSU KAISEN", english: "JUJUTSU KAISEN" } }] } } };
      }
      if (url.includes("/api/trpc/episodes.source")) {
        return [
          {
            result: {
              data: {
                json: {
                  available: true,
                  sourceType: "mp4",
                  language: "dub",
                  url: "/api/proxy/abc",
                  servers: [{ url: "/api/proxy/abc", language: "dub", sourceType: "mp4" }],
                },
              },
            },
          },
        ];
      }
      throw new Error(`unexpected request ${url}`);
    });
    const source = getLocalSources().find((entry) => entry.id === "kurage-dub");
    if (!source?.scrapeShow) throw new Error("Kurage dub source is missing");

    const output = await source.scrapeShow(showContext(proxiedFetcher));
    const stream = output.stream?.[0] as unknown as { type?: string; qualities?: { unknown?: { url?: string } } };
    expect(stream?.type).toBe("file");
    const url = new URL(stream?.qualities?.unknown?.url ?? "");
    expect(url.searchParams.get("destination")).toBe("https://kurage.live/api/proxy/abc");
    expect(url.searchParams.get("referer")).toBe("https://kurage.live/");
  });

  it("resolves VICE TV episodes including episodes filed in the web season", async () => {
    const proxiedFetcher = vi.fn(async (url: string) => {
      if (url.includes("/api/v1/shows?")) {
        return [{ id: "show-1", title: "MOST EXPENSIVEST", slug: "most-expensivest" }];
      }
      if (url.includes("/api/v1/seasons?")) {
        return [
          { id: "season-3", season_number: 3 },
          { id: "season-web", season_number: 0 },
        ];
      }
      if (url.includes("season_id=season-3")) {
        return [
          {
            id: "ep-1",
            title: "Digi Sex",
            duration: 1356,
            episode: { episode_number: 1, season: { season_number: 3 } },
          },
          {
            id: "ep-20",
            title: "Lake Life",
            duration: 1359,
            episode: { episode_number: 20, season: { season_number: 3 } },
          },
        ];
      }
      if (url.includes("season_id=season-web")) {
        return [
          {
            id: "ep-stirring",
            title: "Stirring the Pot",
            duration: 1357,
            episode: { episode_number: 2, season: { season_number: 0 } },
          },
        ];
      }
      throw new Error(`unexpected request ${url}`);
    });
    const source = getLocalSources().find((entry) => entry.id === "vice-tv");
    if (!source?.scrapeShow) throw new Error("VICE TV source is missing");
    const context = {
      media: {
        type: "show",
        tmdbId: "74806",
        title: "Most Expensivest",
        releaseYear: 2017,
        originalLanguage: "en",
        season: { number: 3, title: "Season 3" },
        episode: { number: 20, title: "Lake Life" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<NonNullable<typeof source.scrapeShow>>[0];

    const lake = await source.scrapeShow(context);
    const lakeStream = lake.stream?.[0];
    if (lakeStream?.type !== "hls") throw new Error("VICE TV stream is not HLS");
    const lakePlaylist = new URL(lakeStream.playlist);
    expect(lakePlaylist.searchParams.get("destination")).toBe(
      "https://edge-api.vice.com/v1/transcoder/manifests/video/ep-20.m3u8",
    );
    expect(lakePlaylist.searchParams.get("rewrite")).toBe("m3u8");

    const stirringContext = {
      ...context,
      media: {
        ...context.media,
        episode: { number: 2, title: "Stirring the Pot" },
      },
    } as unknown as Parameters<NonNullable<typeof source.scrapeShow>>[0];
    const stirring = await source.scrapeShow(stirringContext);
    const stirringStream = stirring.stream?.[0];
    if (stirringStream?.type !== "hls") throw new Error("VICE TV web-season stream is not HLS");
    expect(new URL(stirringStream.playlist).searchParams.get("destination")).toBe(
      "https://edge-api.vice.com/v1/transcoder/manifests/video/ep-stirring.m3u8",
    );
  });

  it("finds an English YouTube full movie through Invidious and keeps its direct HLS URL", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("/api/v1/search?") && url.includes("type=video")) {
        return [{ videoId: "abc123", title: "The Matrix Full Movie", author: "Archive", lengthSeconds: 5000 }];
      }
      if (url.includes("/api/v1/videos/abc123")) {
        return { title: "The Matrix Full Movie", hlsUrl: "https://yt.example/api/manifest/file/index.m3u8" };
      }
      throw new Error(`unexpected request ${url}`);
    });
    const source = getLocalSources().find((entry) => entry.id === "invidious");
    if (!source?.scrapeMovie) throw new Error("Invidious source is missing");
    const context = {
      media: { type: "movie", tmdbId: "603", title: "The Matrix", releaseYear: 1999, originalLanguage: "en" },
      fetcher,
      proxiedFetcher: vi.fn(),
      progress: vi.fn(),
    } as unknown as Parameters<NonNullable<typeof source.scrapeMovie>>[0];
    const output = await source.scrapeMovie(context);
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("Invidious stream is not HLS");
    expect(new URL(stream.playlist).origin).toBe("https://yt.example");
    expect(new URL(stream.playlist).searchParams.get("local")).toBe("true");
  });

  it("finds an English Dailymotion upload and returns its HLS manifest", async () => {
    const proxiedFetcher = vi.fn(async (url: string) => {
      if (url.includes("api.dailymotion.com/videos")) {
        return { list: [{ id: "x6vtqh2", title: "Most Expensivest S01 E01", duration: 1360 }] };
      }
      if (url.includes("/player/metadata/video/x6vtqh2")) {
        return {
          language: "en",
          qualities: { auto: [{ type: "application/x-mpegURL", url: "https://cdn.dm.example/master.m3u8" }] },
        };
      }
      throw new Error(`unexpected request ${url}`);
    });
    const source = getLocalSources().find((entry) => entry.id === "dailymotion");
    if (!source?.scrapeShow) throw new Error("Dailymotion source is missing");
    const context = {
      media: {
        type: "show",
        tmdbId: "74806",
        title: "Most Expensivest",
        releaseYear: 2017,
        originalLanguage: "en",
        season: { number: 1, title: "Season 1" },
        episode: { number: 1, title: "Treat Yo' Self" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<NonNullable<typeof source.scrapeShow>>[0];
    const output = await source.scrapeShow(context);
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("Dailymotion stream is not HLS");
    expect(new URL(stream.playlist).searchParams.get("destination")).toBe(
      "https://cdn.dm.example/master.m3u8",
    );
  });

  it("ignores videos that only mention the show's name", async () => {
    const candidates = [
      // A short clip without an episode marker.
      { id: "news1", title: "The Wire: Hunt for answers", duration: 720 },
      // Another channel's show with its own S01E11 that mentions the show.
      {
        id: "news2",
        title: "FNHWPB S01E11: Prerna destroys Shabana Azmi, The Wire, AAP activists, Kanhaiyya Kumar and many more",
        duration: 1077,
      },
    ];
    const proxiedFetcher = vi.fn(async (url: string) => {
      if (url.includes("api.dailymotion.com/videos")) {
        return { list: candidates };
      }
      throw new Error(`unexpected request ${url}`);
    });
    const source = getLocalSources().find((entry) => entry.id === "dailymotion");
    if (!source?.scrapeShow) throw new Error("Dailymotion source is missing");
    const context = {
      media: {
        type: "show",
        tmdbId: "1438",
        title: "The Wire",
        releaseYear: 2002,
        originalLanguage: "en",
        season: { number: 1, title: "Season 1" },
        episode: { number: 11, title: "The Hunt" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<NonNullable<typeof source.scrapeShow>>[0];
    await expect(source.scrapeShow(context)).rejects.toThrow(/No streams found/i);
  });
});
