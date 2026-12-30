import { getBuiltinSources, NotFoundError } from "@movie-web/providers";
import { describe, expect, it, vi } from "vitest";

import { sourcePriorityScore, resetSourceHealthForTests } from "@/backend/providers/sourceHealth";
import { SOURCE_TIER_RECORD, curatedSourceRanks } from "@/backend/providers/sourceTiers";
import {
  applySourceOverrides,
  decryptVidSpeedUrl,
  extractAniEmbedProviders,
  extractVumetoSession,
  getLocalEmbeds,
  getLocalSources,
  normalizeHindiSourceEmbeds,
  normalizeSoaperSeasonHeadings,
  normalizeSourceOutput,
  pickAniListMatch,
  resetAniEmbedCacheForTests,
} from "@/backend/providers/providerOverrides";

const aniEmbedPageData = {
  type: "data",
  nodes: [
    null,
    {
      type: "data",
      data: [
        { id: 3 },
        { subProviders: 2, dubProviders: 16 },
        [3, 7, 11, 14],
        { id: 4, default: 5, tip: 6 },
        "nero",
        true,
        "Sub and dub, Fastest, High quality",
        { id: 8, default: 9, tip: 10 },
        "yuki",
        false,
        "Soft sub, Good, Multi quality",
        { id: 12, default: 9, tip: 13 },
        "zuna",
        "Soft sub, Fast, High quality",
        { id: 15, default: 9, tip: 13 },
        "sora",
        [17, 18, 19],
        { id: 4, default: 5, tip: 6 },
        { id: 8, default: 9, tip: 10 },
        { id: 15, default: 9, tip: 13 },
        "one-punch-man-jbksu",
        21087,
        30276,
        "https://image.example/s0w8JbuNNxL1YgaHeDWih12C3jG.jpg",
        "21087",
        1,
        "sub",
        null,
      ],
    },
  ],
};

describe("provider overrides", () => {
  it("decrypts VidSpeed XOR-obfuscated URLs", () => {
    const keyHex = "0102";
    const key = [1, 2];
    const plain = "https://ww1.vidspeed.sbs/wp-json/fstream/v1/play?t=abc";
    const encrypted = [...plain]
      .map((char, index) => String.fromCharCode(char.charCodeAt(0) ^ key[index % key.length]))
      .join("");
    const encoded = btoa(encrypted).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

    expect(decryptVidSpeedUrl(`enc:${encoded}`, keyHex)).toBe(plain);
    expect(decryptVidSpeedUrl(plain, keyHex)).toBe(plain);
  });

  it("scrapes LookMovie shows by TMDB ID and resolves the requested episode", async () => {
    const source = getBuiltinSources().find((provider) => provider.id === "8stream");
    if (!source?.scrapeShow) throw new Error("LookMovie source is unavailable");
    const scrape = applySourceOverrides(source).scrapeShow;
    if (!scrape) throw new Error("LookMovie show scraper is unavailable");

    const proxiedFetcher = vi.fn(async (url: string) => {
      const request = new URL(url);
      if (request.pathname === "/v1/shows" && request.searchParams.get("filters[q]")) {
        return {
          items: [
            { id_show: 999, tmdb_id: 999999, title: "MobLand", year: 2025 },
            { id_show: 43886, tmdb_id: 247718, imdb_id: "tt31510819", title: "A localized title", year: 2024 },
          ],
        };
      }
      if (request.pathname === "/v1/shows" && request.searchParams.get("expand") === "episodes") {
        return request.searchParams.get("id") === "43886" ? { episodes: [{ id: 312968, season: 1, episode: 1 }] } : { episodes: [] };
      }
      if (request.pathname === "/v1/episodes/view") {
        return {
          streams: { "1080p": "https://media.example/mobland.m3u8" },
          subtitles: [{ id: 1, url: "/subs/en.vtt", language: "English" }],
        };
      }
      return "#EXTM3U\n#EXT-X-VERSION:3";
    });
    const context = {
      media: {
        type: "show",
        tmdbId: "247718",
        imdbId: "tt31510819",
        title: "MobLand",
        releaseYear: 2025,
        season: { number: 1, tmdbId: "381456" },
        episode: { number: 1, tmdbId: "5180391" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://lmscript.xyz/v1/shows?filters%5Bq%5D=MobLand");
    expect(proxiedFetcher).toHaveBeenNthCalledWith(2, "https://lmscript.xyz/v1/shows?expand=episodes&id=43886");
    expect(proxiedFetcher).toHaveBeenNthCalledWith(3, "https://lmscript.xyz/v1/episodes/view?expand=streams%2Csubtitles&id=312968");
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("LookMovie playlist is missing");
    const playlist = new URL(stream.playlist);
    expect(playlist.searchParams.get("destination")).toBe("https://media.example/mobland.m3u8");
    expect(playlist.searchParams.get("rewrite")).toBe("m3u8");
    expect(stream).toMatchObject({ type: "hls", audioLanguage: "en" });
  });

  it("parses JSON-string LookMovie responses when scraping The Sopranos", async () => {
    const source = getBuiltinSources().find((provider) => provider.id === "8stream");
    if (!source?.scrapeShow) throw new Error("LookMovie source is unavailable");
    const scrape = applySourceOverrides(source).scrapeShow;
    if (!scrape) throw new Error("LookMovie show scraper is unavailable");

    const proxiedFetcher = vi.fn(async (url: string) => {
      const request = new URL(url);
      if (request.pathname === "/v1/shows" && request.searchParams.has("filters[q]")) {
        return JSON.stringify({
          items: [{ id_show: 5197, tmdb_id: 1398, imdb_id: "tt0141842", title: "The Sopranos", year: 1999 }],
        });
      }
      if (request.pathname === "/v1/shows" && request.searchParams.get("expand") === "episodes") {
        return JSON.stringify({ episodes: [{ id: 49393, season: 1, episode: 1 }] });
      }
      if (request.pathname === "/v1/episodes/view") {
        return JSON.stringify({ streams: { "1080p": "https://media.example/sopranos.m3u8" }, subtitles: [] });
      }
      return "#EXTM3U\n#EXT-X-VERSION:3";
    });
    const context = {
      media: {
        type: "show",
        tmdbId: "1398",
        imdbId: "tt0141842",
        title: "The Sopranos",
        releaseYear: 1999,
        season: { number: 1, tmdbId: "3617" },
        episode: { number: 1, tmdbId: "62970" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://lmscript.xyz/v1/shows?filters%5Bq%5D=The+Sopranos");
    expect(proxiedFetcher).toHaveBeenNthCalledWith(2, "https://lmscript.xyz/v1/shows?expand=episodes&id=5197");
    expect(proxiedFetcher).toHaveBeenNthCalledWith(3, "https://lmscript.xyz/v1/episodes/view?expand=streams%2Csubtitles&id=49393");
    expect(output.stream?.[0]).toMatchObject({ type: "hls", audioLanguage: "en" });
  });

  it("retries LookMovie JSON requests when the proxy returns an HTML error page", async () => {
    const source = getBuiltinSources().find((provider) => provider.id === "8stream");
    if (!source?.scrapeShow) throw new Error("LookMovie source is unavailable");
    const scrape = applySourceOverrides(source).scrapeShow;
    if (!scrape) throw new Error("LookMovie show scraper is unavailable");

    let searchAttempts = 0;
    const proxiedFetcher = vi.fn(async (url: string) => {
      const request = new URL(url);
      if (request.pathname === "/v1/shows" && request.searchParams.get("filters[q]")) {
        searchAttempts += 1;
        if (searchAttempts === 1) return "<!DOCTYPE html><html><body>502 Bad Gateway</body></html>";
        return { items: [{ id_show: 93, tmdb_id: 32726, imdb_id: "tt1561755", title: "Bob's Burgers", year: 2011 }] };
      }
      if (request.pathname === "/v1/shows" && request.searchParams.get("expand") === "episodes") {
        return { episodes: [{ id: 41699, season: 1, episode: 1 }] };
      }
      if (request.pathname === "/v1/episodes/view") {
        return { streams: { "720p": "https://media.example/bobs.m3u8" }, subtitles: [] };
      }
      return "#EXTM3U\n#EXT-X-VERSION:3";
    });
    const context = {
      media: {
        type: "show",
        tmdbId: "32726",
        imdbId: "tt1561755",
        title: "Bob's Burgers",
        releaseYear: 2011,
        season: { number: 1, tmdbId: "44000" },
        episode: { number: 1, tmdbId: "769774" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(searchAttempts).toBe(2);
    expect(output.stream?.[0]).toMatchObject({ type: "hls", audioLanguage: "en" });
  });

  it("uses GET for VidSpeed pages and reports the provider's unavailable-stream reason", async () => {
    const source = getBuiltinSources().find((provider) => provider.id === "soapertv");
    if (!source?.scrapeShow) throw new Error("VidSpeed source is unavailable");
    const scrape = applySourceOverrides(source).scrapeShow;
    if (!scrape) throw new Error("VidSpeed show scraper is unavailable");

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce('<script>window.data={"streamTok":"initial-token","urlKey":"abcdef","nonce":"page-nonce"}</script>')
      .mockResolvedValueOnce({ tok: "refreshed-token", urlKey: "abcdef", nonce: "fresh-nonce" })
      .mockResolvedValueOnce({ error: true, message: "No stream source is configured." });
    const context = {
      media: {
        type: "show",
        tmdbId: "247718",
        title: "MobLand",
        releaseYear: 2025,
        season: { number: 1, tmdbId: "381456" },
        episode: { number: 1, tmdbId: "5180391" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    await expect(scrape(context)).rejects.toThrow("No stream source is configured.");
    expect(proxiedFetcher.mock.calls[0][0]).toMatch(/^https:\/\/ww1\.vidspeed\.sbs\/embed\/tv\/247718\/1\/1\/?\?v=/);
    expect(proxiedFetcher.mock.calls[0][1]).toMatchObject({ method: "GET" });
  });

  it("normalizes Soaper season headings without changing other page text", () => {
    expect(normalizeSoaperSeasonHeadings("<h4>Season 1:</h4><p>Season 1 recap</p>")).toBe(
      "<h4>Season1:</h4><p>Season 1 recap</p>",
    );
    expect(normalizeSoaperSeasonHeadings("<h4>Season&nbsp;2</h4>")).toBe("<h4>Season2</h4>");
  });

  it("ignores malformed Hindi scraper entries and keeps known language embeds", () => {
    expect(
      normalizeHindiSourceEmbeds([
        null,
        { file: "https://media.example/en.m3u8", label: " English " },
        { file: "https://media.example/ta.m3u8", label: "Tamil" },
        { file: "https://media.example/unknown.m3u8", label: "Klingon" },
        { file: 42, label: "Hindi" },
        { file: "https://media.example/missing-label.m3u8" },
      ]),
    ).toEqual([
      { embedId: "hindiscrape-english", url: "https://media.example/en.m3u8" },
      { embedId: "hindiscrape-tamil", url: "https://media.example/ta.m3u8" },
    ]);
    expect(normalizeHindiSourceEmbeds(undefined)).toEqual([]);
  });

  it("normalizes incomplete 2Embed responses so the provider runner can process them", async () => {
    const source = getBuiltinSources().find((provider) => provider.id === "2embed");
    if (!source?.scrapeMovie) throw new Error("2Embed source is unavailable");
    const scrape = applySourceOverrides(source).scrapeMovie;
    if (!scrape) throw new Error("2Embed movie scraper is unavailable");

    const fetchFull = vi.fn().mockResolvedValue({ statusCode: 200, body: { stream: [] } });
    const context = {
      media: { type: "movie", tmdbId: "247718", imdbId: "tt1234567", title: "MobLand", releaseYear: 2025 },
      fetcher: Object.assign(vi.fn(), { full: fetchFull }),
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    await expect(scrape(context)).resolves.toEqual({ stream: [], embeds: [] });
    expect(fetchFull).toHaveBeenCalledWith("https://2embed.wafflehacker.io/scrape?id=tt1234567");
  });

  it("scrapes valid English Hindi-catalog embeds without throwing on malformed entries", async () => {
    const source = getBuiltinSources().find((provider) => provider.id === "hindiscraper");
    if (!source?.scrapeMovie) throw new Error("Hindi source is unavailable");
    const scrape = applySourceOverrides(source).scrapeMovie;
    if (!scrape) throw new Error("Hindi movie scraper is unavailable");

    const proxiedFetcher = vi.fn().mockResolvedValue({
      sources: [
        { file: "https://media.example/en.m3u8", label: " English " },
        { file: "https://media.example/malformed.m3u8" },
        { file: "https://media.example/hi.m3u8", label: "Hindi" },
      ],
    });
    const context = {
      media: { type: "movie", tmdbId: "247718", title: "MobLand", releaseYear: 2025 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    await expect(scrape(context)).resolves.toEqual({
      embeds: [{ embedId: "hindiscrape-english", url: "https://media.example/en.m3u8" }],
    });
    expect(proxiedFetcher).toHaveBeenCalledWith("/movie/247718", { baseUrl: "https://hindiscrape.whvx.net" });
  });

  it("reports no streams when the Hindi catalog has no valid English embed", async () => {
    const source = getBuiltinSources().find((provider) => provider.id === "hindiscraper");
    if (!source?.scrapeMovie) throw new Error("Hindi source is unavailable");
    const scrape = applySourceOverrides(source).scrapeMovie;
    if (!scrape) throw new Error("Hindi movie scraper is unavailable");

    const context = {
      media: { type: "movie", tmdbId: "247718", title: "MobLand", releaseYear: 2025 },
      proxiedFetcher: vi.fn().mockResolvedValue({ sources: [{ file: "https://media.example/hi.m3u8", label: "Hindi" }] }),
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    await expect(scrape(context)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("scrapes Vumeto movie streams through the embed session and resolve endpoint", async () => {
    const source = getLocalSources().find((provider) => provider.id === "streamm4u");
    if (!source?.scrapeMovie) throw new Error("Vumeto source is unavailable");
    const scrape = source.scrapeMovie;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce(
        '<html><head><meta name="vumeto-session" content="session-token" data-providers="streamm4u" data-primary-provider="streamm4u"></head></html>',
      )
      .mockResolvedValueOnce({
        sources: [
          {
            url: "/media/abc123/index.m3u8",
            type: "application/x-mpegurl",
            label: "1600p",
            language: "English",
            subtitles: [{ label: "English", lang: "en", url: "/media/subs/en.vtt" }],
          },
          {
            url: "https://cdn.example/backup.mp4",
            type: "video/mp4",
            label: "720p",
            language: "English",
            subtitles: [],
          },
        ],
      });
    const context = {
      media: { type: "movie", tmdbId: "27205", title: "Inception", releaseYear: 2010 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://player.vumeto.live/embed/movie/27205", {
      headers: { Referer: "https://player.vumeto.live/" },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(
      2,
      "https://player.vumeto.live/_player/resolve?type=movie&id=27205&provider=streamm4u",
      {
        headers: {
          "X-Vumeto-Session": "session-token",
          Referer: "https://player.vumeto.live/embed/movie/27205",
          Origin: "https://player.vumeto.live",
        },
      },
    );
    expect(output.stream).toHaveLength(2);

    const playlist = output.stream?.[0];
    if (playlist?.type !== "hls") throw new Error("Vumeto movie playlist is missing");
    const decodedPlaylist = decodeURIComponent(playlist.playlist);
    expect(decodedPlaylist).toContain("https://player.vumeto.live/media/abc123/index.m3u8");
    expect(decodedPlaylist).toContain("rewrite=m3u8");
    expect(playlist.captions[0]).toMatchObject({ language: "en", type: "vtt" });

    expect(output.stream?.[1]).toMatchObject({
      id: "mirror-1",
      type: "file",
      qualities: { unknown: { type: "mp4" } },
    });
  });

  it("resolves Vumeto series episodes with the season and episode query", async () => {
    const source = getLocalSources().find((provider) => provider.id === "uwu");
    if (!source?.scrapeShow) throw new Error("Vumeto show source is unavailable");
    const scrape = source.scrapeShow;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce('<meta content="episode-token" name="vumeto-session">')
      .mockResolvedValueOnce(
        JSON.stringify({
          sources: [
            {
              url: "https://img1.example/hls_mps/210544560/720/index_384.m3u8?auth_key=abc",
              type: "application/x-mpegurl",
              label: "720p",
              language: "English",
              subtitles: [{ label: "English", lang: "en", url: "/media/subs/episode.vtt" }],
            },
          ],
        }),
      );
    const context = {
      media: {
        type: "show",
        tmdbId: "108978",
        title: "Reacher",
        releaseYear: 2022,
        season: { number: 1, tmdbId: "114573" },
        episode: { number: 1, tmdbId: "2869838" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://player.vumeto.live/embed/tv/108978/1/1", {
      headers: { Referer: "https://player.vumeto.live/" },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(
      2,
      "https://player.vumeto.live/_player/resolve?type=tv&id=108978&season=1&episode=1&provider=uwu",
      {
        headers: {
          "X-Vumeto-Session": "episode-token",
          Referer: "https://player.vumeto.live/embed/tv/108978/1/1",
          Origin: "https://player.vumeto.live",
        },
      },
    );
    expect(output.stream?.[0]).toMatchObject({ id: "primary", type: "hls" });
  });

  it("reports no streams when the Vumeto embed page has no player session", async () => {
    const source = getLocalSources().find((provider) => provider.id === "uwu");
    if (!source?.scrapeMovie) throw new Error("Vumeto source is unavailable");
    const scrape = source.scrapeMovie;

    const context = {
      media: { type: "movie", tmdbId: "27205", title: "Inception", releaseYear: 2010 },
      proxiedFetcher: vi.fn().mockResolvedValueOnce("<html><body></body></html>"),
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    await expect(scrape(context)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("streams Vumeto media through the proxy with HLS rewriting", async () => {
    const source = getLocalSources().find((provider) => provider.id === "moviebox-0930");
    if (!source?.scrapeMovie) throw new Error("Vumeto source is unavailable");
    const scrape = source.scrapeMovie;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce('<meta name="vumeto-session" content="session-token" data-providers="moviebox-0930">')
      .mockResolvedValueOnce({
        sources: [
          {
            url: "https://media.vumeto.live/tv_shows/4s/60574%20Peaky_Blinders/Season%2001%2059914/hls/ep_01%20972056/master.m3u8",
            type: "application/x-mpegurl",
            label: "auto",
            language: "Original",
            subtitles: [{ label: "English", lang: "en", url: "/media/subs/en.vtt" }],
          },
        ],
      });
    const context = {
      media: {
        type: "show",
        tmdbId: "60574",
        title: "Peaky Blinders",
        releaseYear: 2013,
        season: { number: 1, tmdbId: "59914" },
        episode: { number: 1, tmdbId: "972056" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    const playlist = output.stream?.[0];
    if (playlist?.type !== "hls") throw new Error("Vumeto show playlist is missing");
    const proxiedPlaylist = new URL(playlist.playlist);
    expect(proxiedPlaylist.pathname).toBe("/stream.m3u8");
    expect(proxiedPlaylist.searchParams.get("destination")).toBe(
      "https://media.vumeto.live/tv_shows/4s/60574%20Peaky_Blinders/Season%2001%2059914/hls/ep_01%20972056/master.m3u8",
    );
    expect(proxiedPlaylist.searchParams.get("rewrite")).toBe("m3u8");
    expect(decodeURIComponent(playlist.captions[0]?.url ?? "")).toContain("https://player.vumeto.live/media/subs/en.vtt");
  });

  it("scrapes VidFast movie streams through enc-dec and its server list", async () => {
    const source = getLocalSources().find((provider) => provider.id === "vidfast");
    if (!source?.scrapeMovie) throw new Error("VidFast source is unavailable");
    const scrape = source.scrapeMovie;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce('<html><script id="__NEXT_DATA__" type="application/json">{"props":{"en":"encrypted-page"}}</script></html>')
      .mockResolvedValueOnce({
        status: 200,
        result: { servers: "https://cdn.example/servers", stream: "https://cdn.example/stream", token: "csrf-token" },
      })
      .mockResolvedValueOnce("encrypted-servers")
      .mockResolvedValueOnce({ result: [{ name: "Alpha", data: "srv-alpha" }, { name: "Unknown", data: "srv-other" }] })
      .mockResolvedValueOnce("encrypted-stream")
      .mockResolvedValueOnce({ result: { url: "https://cdn.example/master.m3u8", quality: "1080p" } });
    const context = {
      media: { type: "movie", tmdbId: "550", title: "Fight Club", releaseYear: 1999 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://vidfast.pro/movie/550", {
      headers: { Referer: "https://vidfast.pro/movie/550", "User-Agent": expect.any(String) },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(
      2,
      "https://enc-dec.app/api/enc-vidfast?text=encrypted-page&version=1",
      { headers: { Referer: "https://vidfast.pro/movie/550", Origin: "https://vidfast.pro", "User-Agent": expect.any(String) } },
    );
    expect(proxiedFetcher).toHaveBeenNthCalledWith(3, "https://cdn.example/servers", {
      method: "POST",
      headers: {
        Referer: "https://vidfast.pro/movie/550",
        Origin: "https://vidfast.pro",
        "User-Agent": expect.any(String),
        "X-CSRF-Token": "csrf-token",
      },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(4, "https://enc-dec.app/api/dec-vidfast", {
      method: "POST",
      body: { text: "encrypted-servers", version: "1" },
      headers: { Referer: "https://vidfast.pro/movie/550", Origin: "https://vidfast.pro", "User-Agent": expect.any(String), "Content-Type": "application/json" },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(5, "https://cdn.example/stream/srv-alpha", {
      method: "POST",
      headers: {
        Referer: "https://vidfast.pro/movie/550",
        Origin: "https://vidfast.pro",
        "User-Agent": expect.any(String),
        "X-CSRF-Token": "csrf-token",
      },
    });

    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("VidFast playlist is missing");
    const playlist = decodeURIComponent(stream.playlist);
    expect(playlist).toContain("https://cdn.example/master.m3u8");
    expect(playlist).toContain("rewrite=m3u8");
    expect(playlist).toContain("referer=https://vidfast.pro/");
  });

  it("scrapes VidLink movie streams with the signed CDN cookie kept on every proxy URL", async () => {
    const source = getLocalSources().find((provider) => provider.id === "vidlink");
    if (!source?.scrapeMovie) throw new Error("VidLink source is unavailable");
    const scrape = source.scrapeMovie;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce({ result: "encrypted-id" })
      .mockResolvedValueOnce({
        sourceId: "mwVault",
        stream: {
          deliveryType: "hls",
          playlist: "https://sbcdn7.hakunaymatata.com/hls/abc/local.m3u8",
          playlistHeaders: {
            Cookie: "Edge-Cache-Cookie=urlprefix=abc;sign=def",
            Origin: "https://sbcdn7.hakunaymatata.com",
            Referer: "https://sbcdn7.hakunaymatata.com/",
          },
          captions: [
            { language: "English", url: "https://cacdn.hakunaymatata.com/subtitle/en.srt" },
            { language: "Arabic", url: "https://cacdn.hakunaymatata.com/subtitle/ar.srt" },
          ],
        },
      });
    const context = {
      media: { type: "movie", tmdbId: "603", title: "The Matrix", releaseYear: 1999 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://enc-dec.app/api/enc-vidlink?text=603");
    expect(proxiedFetcher).toHaveBeenNthCalledWith(2, "https://vidlink.pro/api/b/movie/encrypted-id", {
      headers: { Referer: "https://vidlink.pro/", Origin: "https://vidlink.pro" },
    });
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("VidLink playlist is missing");
    const playlist = new URL(stream.playlist);
    expect(playlist.pathname).toBe("/stream.m3u8");
    expect(playlist.searchParams.get("destination")).toBe("https://sbcdn7.hakunaymatata.com/hls/abc/local.m3u8");
    expect(playlist.searchParams.get("rewrite")).toBe("m3u8");
    expect(playlist.searchParams.get("cookie")).toBe("Edge-Cache-Cookie=urlprefix=abc;sign=def");
    expect(playlist.searchParams.get("referer")).toBe("https://sbcdn7.hakunaymatata.com/");
    expect(stream.captions).toHaveLength(1);
    expect(stream.captions[0]).toMatchObject({ language: "en", type: "srt" });
  });

  it("scrapes VidLink TV episodes through the show endpoint", async () => {
    const source = getLocalSources().find((provider) => provider.id === "vidlink");
    if (!source?.scrapeShow) throw new Error("VidLink show scraper is unavailable");
    const scrape = source.scrapeShow;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce({ result: "encrypted-tv-id" })
      .mockResolvedValueOnce({
        sourceId: "mwVault",
        stream: {
          type: "file",
          deliveryType: "file",
          qualities: {
            "360": {
              type: "mp4",
              url: "https://bcdn4.hakunaymatata.com/resource/abc.mp4?sign=1&t=2",
              headers: {},
            },
          },
          captions: [],
        },
      });
    const context = {
      media: {
        type: "show",
        tmdbId: "4605",
        title: "The Suite Life of Zack & Cody",
        releaseYear: 2005,
        season: { number: 3, tmdbId: "14031" },
        episode: { number: 2, tmdbId: "333520" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://enc-dec.app/api/enc-vidlink?text=4605");
    expect(proxiedFetcher).toHaveBeenNthCalledWith(2, "https://vidlink.pro/api/b/tv/encrypted-tv-id/3/2", {
      headers: { Referer: "https://vidlink.pro/", Origin: "https://vidlink.pro" },
    });
    const stream = output.stream?.[0];
    if (stream?.type !== "file") throw new Error("VidLink file stream is missing");
    const fileUrl = decodeURIComponent(Object.values(stream.qualities)[0]?.url ?? "");
    expect(fileUrl).toContain("https://bcdn4.hakunaymatata.com/resource/abc.mp4?sign=1&t=2");
    expect(fileUrl).toContain("referer=https://bcdn4.hakunaymatata.com/");
    expect(fileUrl).toContain("origin=https://bcdn4.hakunaymatata.com");
  });

  it("scrapes MeowTV through its one-use ticket and decryption helper", async () => {
    const source = getLocalSources().find((provider) => provider.id === "meowtv");
    if (!source?.scrapeMovie) throw new Error("MeowTV source is unavailable");
    const scrape = source.scrapeMovie;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce({ ticket: "ticket-1" })
      .mockResolvedValueOnce({ error: "No stream" })
      .mockResolvedValueOnce({ ticket: "ticket-2" })
      .mockResolvedValueOnce({ n: "payload", d: "encrypted" })
      .mockResolvedValueOnce({
        status: 200,
        result: { language: "English", url: "https://img1.fcxmb.com/myhls/abc/index.m3u8?Expires=1&Signature=x" },
      });
    const context = {
      media: { type: "movie", tmdbId: "603", title: "The Matrix", releaseYear: 1999 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://api.meowtv.ru/streams/ticket", {
      method: "POST",
      headers: {
        Referer: "https://meowtv.ru/",
        Origin: "https://meowtv.ru",
        "User-Agent": expect.any(String),
      },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(2, "https://api.meowtv.ru/streams/movie/603?s=english", {
      headers: {
        Referer: "https://meowtv.ru/",
        Origin: "https://meowtv.ru",
        "User-Agent": expect.any(String),
        "X-Stream-Ticket": "ticket-1",
      },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(4, "https://api.meowtv.ru/streams/movie/603?s=dcloud", {
      headers: expect.objectContaining({ "X-Stream-Ticket": "ticket-2" }),
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(5, "https://enc-dec.app/api/dec-meowtv", {
      method: "POST",
      body: { data: { n: "payload", d: "encrypted" } },
      headers: { "Content-Type": "application/json" },
    });
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("MeowTV playlist is missing");
    const playlist = new URL(stream.playlist);
    expect(playlist.pathname).toBe("/stream.m3u8");
    expect(playlist.searchParams.get("destination")).toBe(
      "https://img1.fcxmb.com/myhls/abc/index.m3u8?Expires=1&Signature=x",
    );
    expect(playlist.searchParams.get("rewrite")).toBe("m3u8");
    expect(stream).toMatchObject({ audioLanguage: "en" });
  });

  it("asks MeowTV for a specific episode when scraping a show", async () => {
    const source = getLocalSources().find((provider) => provider.id === "meowtv");
    if (!source?.scrapeShow) throw new Error("MeowTV show scraper is unavailable");
    const scrape = source.scrapeShow;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce({ ticket: "ticket-1" })
      .mockResolvedValueOnce({ n: "payload", d: "encrypted" })
      .mockResolvedValueOnce({ status: 200, result: { language: "Hindi", url: "https://img1.fcxmb.com/hls/ep/index.m3u8" } });
    const context = {
      media: {
        type: "show",
        tmdbId: "1438",
        title: "The Wire",
        releaseYear: 2002,
        season: { number: 1, tmdbId: "3848" },
        episode: { number: 1, tmdbId: "66452" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(2, "https://api.meowtv.ru/streams/tv/1438/1/1?s=english", {
      headers: expect.objectContaining({ "X-Stream-Ticket": "ticket-1" }),
    });
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("MeowTV episode playlist is missing");
    expect(stream).not.toHaveProperty("audioLanguage");
  });

  it("scrapes Cinejoy streams through its encrypted binary exchange", async () => {
    const source = getLocalSources().find((provider) => provider.id === "cinejoy");
    if (!source?.scrapeMovie) throw new Error("Cinejoy source is unavailable");
    const scrape = source.scrapeMovie;

    const toBase64 = (bytes: Uint8Array) => btoa([...bytes].map((byte) => String.fromCharCode(byte)).join(""));
    const toBase64Url = (bytes: Uint8Array) =>
      toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const payloadBytes = Uint8Array.from([0, 1, 2, 253, 254, 255]);
    const encryptedBytes = Uint8Array.from([10, 20, 30, 40]);
    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce({ servers: [{ name: "Light", status: "ok" }] })
      .mockResolvedValueOnce({ result: { data: toBase64Url(payloadBytes), state: { responseKey: "rk-1", aad: "aad-1" } } })
      .mockResolvedValueOnce(toBase64(encryptedBytes))
      .mockResolvedValueOnce({
        status: 200,
        result: { data: { stream: [{ type: "hls", playlist: "https://lightspeed.st/hls/abc/1/master.m3u8" }] } },
      });
    const context = {
      media: { type: "movie", tmdbId: "603", imdbId: "tt0133093", title: "The Matrix", releaseYear: 1999 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://api.wing.st/servers", {
      headers: {
        Accept: "*/*",
        Referer: "https://cinejoy.pk/",
        Origin: "https://cinejoy.pk",
        "User-Agent": expect.any(String),
      },
    });
    const requestUrl =
      "https://api.wing.st/?title=The%20Matrix&type=movie&year=1999&imdb=tt0133093&tmdb=603&server=Light";
    expect(proxiedFetcher).toHaveBeenNthCalledWith(
      2,
      `https://enc-dec.app/api/enc-cinejoy?url=${encodeURIComponent(requestUrl)}`,
    );
    const binaryCall = proxiedFetcher.mock.calls[2];
    const binaryProxyUrl = new URL(binaryCall[0]);
    expect(binaryProxyUrl.pathname).toBe("/proxy");
    expect(binaryProxyUrl.searchParams.get("destination")).toBe("https://api.wing.st/g");
    expect(binaryProxyUrl.searchParams.get("b64")).toBe("1");
    expect(binaryCall[1].method).toBe("POST");
    expect(binaryCall[1].body).toEqual(payloadBytes);
    expect(binaryCall[1].headers).toMatchObject({ Referer: "https://cinejoy.pk/", Origin: "https://cinejoy.pk" });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(4, "https://enc-dec.app/api/dec-cinejoy", {
      method: "POST",
      body: { text: toBase64Url(encryptedBytes), state: { responseKey: "rk-1", aad: "aad-1" } },
      headers: { "Content-Type": "application/json" },
    });
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("Cinejoy playlist is missing");
    const playlist = new URL(stream.playlist);
    expect(playlist.pathname).toBe("/stream.m3u8");
    expect(playlist.searchParams.get("destination")).toBe("https://lightspeed.st/hls/abc/1/master.m3u8");
    expect(playlist.searchParams.get("rewrite")).toBe("m3u8");
    expect(playlist.searchParams.get("referer")).toBe("https://cinejoy.pk/");
    expect(playlist.searchParams.get("origin")).toBe("https://cinejoy.pk");
  });

  it("scrapes Vidzee movie and show streams through its per-server API", async () => {
    const source = getLocalSources().find((provider) => provider.id === "vidzee");
    if (!source?.scrapeMovie || !source?.scrapeShow) throw new Error("Vidzee source is unavailable");

    const proxiedFetcher = vi.fn(async (url: string) => {
      if (url.includes("/streams/tv/1396/1/1?s=dcloud")) {
        return JSON.stringify({
          language: "English",
          url: "https://cdn2.ngcloud.app/tv/abcdef/bigtits.m3u8",
        });
      }
      if (url.includes("/streams/movie/13490?s=dcloud")) {
        return { language: "Auto", url: "https://cdn2.ngcloud.app/movie/abcdef/bigtits.m3u8", headers: {} };
      }
      return JSON.stringify({ error: "Unknown server" });
    });
    const context = {
      media: { type: "movie", tmdbId: "13490", imdbId: "tt0494652", title: "Welcome Home Roscoe Jenkins", releaseYear: 2008 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof source.scrapeMovie>[0];

    const movie = await source.scrapeMovie(context);
    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://core.vidzee.wtf/streams/movie/13490?s=dcloud&e=0", {
      headers: { Referer: "https://player.vidzee.wtf/", Origin: "https://player.vidzee.wtf" },
    });
    const stream = movie.stream?.[0];
    if (stream?.type !== "hls") throw new Error("Vidzee playlist is missing");
    const playlist = new URL(stream.playlist);
    expect(playlist.pathname).toBe("/stream.m3u8");
    expect(playlist.searchParams.get("destination")).toBe("https://cdn2.ngcloud.app/movie/abcdef/bigtits.m3u8");
    expect(playlist.searchParams.get("referer")).toBe("https://player.vidzee.wtf/");
    expect(playlist.searchParams.get("rewrite")).toBe("m3u8");

    const show = await source.scrapeShow({
      ...context,
      media: { type: "show", tmdbId: "1396", title: "Breaking Bad", releaseYear: 2008, season: { number: 1 }, episode: { number: 1 } },
    } as unknown as Parameters<typeof source.scrapeShow>[0]);
    const showStream = show.stream?.[0];
    if (showStream?.type !== "hls") throw new Error("Vidzee show playlist is missing");
    expect(decodeURIComponent(showStream.playlist)).toContain("https://cdn2.ngcloud.app/tv/abcdef/bigtits.m3u8");
    expect(showStream).toMatchObject({ audioLanguage: "en" });
  });

  it("discovers extra Vumeto providers automatically and resolves only those", async () => {
    const source = getLocalSources().find((provider) => provider.id === "vumeto-scan");
    if (!source?.scrapeMovie) throw new Error("Vumeto scan source is unavailable");
    const proxiedFetcher = vi.fn(async (url: string) => {
      if (url === "https://player.vumeto.live/embed/movie/13490") {
        return '<meta name="vumeto-session" content="s1" data-providers="stream-library,uwu,new-provider,future-provider">';
      }
      if (url.includes("provider=new-provider")) {
        return { sources: [{ url: "https://media.vumeto.live/new.m3u8", type: "application/x-mpegurl" }] };
      }
      if (url.includes("provider=future-provider")) return { error: "busy" };
      throw new Error(`unexpected request ${url}`);
    });
    const output = await source.scrapeMovie({
      media: { type: "movie", tmdbId: "13490", title: "Welcome Home Roscoe Jenkins", releaseYear: 2008 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof source.scrapeMovie>[0]);

    const urls = proxiedFetcher.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes("provider=new-provider"))).toBe(true);
    expect(urls.some((url) => url.includes("provider=future-provider"))).toBe(true);
    expect(urls.some((url) => url.includes("provider=stream-library"))).toBe(false);
    expect(urls.some((url) => url.includes("provider=uwu"))).toBe(false);
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("Vumeto scan playlist is missing");
    expect(decodeURIComponent(stream.playlist)).toContain("https://media.vumeto.live/new.m3u8");
  });

  it("asks Cinejoy for the episode of a show", async () => {
    const source = getLocalSources().find((provider) => provider.id === "cinejoy");
    if (!source?.scrapeShow) throw new Error("Cinejoy show scraper is unavailable");
    const scrape = source.scrapeShow;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce({ servers: [{ name: "Light", status: "ok" }] })
      .mockResolvedValueOnce({ result: { data: "AAEC", state: "state-2" } });
    const context = {
      media: {
        type: "show",
        tmdbId: "1438",
        imdbId: "tt0306414",
        title: "The Wire",
        releaseYear: 2002,
        season: { number: 1, tmdbId: "3848" },
        episode: { number: 1, tmdbId: "66452" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    await expect(scrape(context)).rejects.toBeInstanceOf(NotFoundError);

    const requestUrl =
      "https://api.wing.st/?title=The%20Wire&type=series&year=2002&imdb=tt0306414&tmdb=1438&server=Light&season=1&episode=1";
    expect(proxiedFetcher).toHaveBeenNthCalledWith(
      2,
      `https://enc-dec.app/api/enc-cinejoy?url=${encodeURIComponent(requestUrl)}`,
    );
  });

  it("scrapes Zen dub anime streams through the Vumeto embed list", async () => {
    const source = getLocalSources().find((provider) => provider.id === "zendub");
    if (!source?.scrapeShow) throw new Error("Zen Dub source is unavailable");
    const scrape = source.scrapeShow;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce('<meta name="vumeto-session" content="session-token" data-providers="stream-library,aniembed">')
      .mockResolvedValueOnce({
        sources: [
          { url: "https://aniembed.se/e/21087/1?lang=sub&autoplay=1", type: "embed", label: "Zen · Sub" },
          { url: "https://aniembed.se/e/21087/1?lang=dub&autoplay=1", type: "embed", label: "Zen · Dub" },
        ],
      })
      .mockResolvedValueOnce({ nodes: [{ id: "one-punch-man-jbksu" }] })
      .mockResolvedValueOnce({
        sources: [{ url: "https://s-91.megavid.se/i/abc/d/deeznuts.txt", type: "application/vnd.apple.mpegurl" }],
      });
    const context = {
      media: {
        type: "show",
        tmdbId: "63926",
        imdbId: "tt4508902",
        title: "One-Punch Man",
        releaseYear: 2015,
        season: { number: 1, tmdbId: "74804" },
        episode: { number: 1, tmdbId: "1153785" },
      },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://player.vumeto.live/embed/tv/63926/1/1", {
      headers: { Referer: "https://player.vumeto.live/" },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(
      2,
      "https://player.vumeto.live/_player/resolve?type=tv&id=63926&season=1&episode=1&provider=aniembed",
      {
        headers: {
          "X-Vumeto-Session": "session-token",
          Referer: "https://player.vumeto.live/embed/tv/63926/1/1",
          Origin: "https://player.vumeto.live",
        },
      },
    );
    expect(proxiedFetcher).toHaveBeenNthCalledWith(3, "https://aniembed.se/e/21087/1/__data.json?lang=dub", {
      headers: { Referer: "https://aniembed.se/" },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(
      4,
      "https://pp.animex.one/rest/api/sources?id=one-punch-man-jbksu&epNum=1&type=dub&providerId=nero",
      { headers: { Referer: "https://aniembed.se/" } },
    );
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("Zen Dub stream is missing");
    const playlist = decodeURIComponent(stream.playlist);
    expect(playlist).toContain("https://s-91.megavid.se/i/abc/d/deeznuts.txt");
    expect(playlist).toContain("rewrite=m3u8");
    expect(stream).toMatchObject({ audioLanguage: "en" });
  });

  it("takes turns resolving different Vumeto providers", async () => {
    const flux = getLocalSources().find((provider) => provider.id === "streamm4u");
    const kumo = getLocalSources().find((provider) => provider.id === "uwu");
    if (!flux?.scrapeMovie || !kumo?.scrapeMovie) throw new Error("Vumeto sources are unavailable");
    const scrapeFlux = flux.scrapeMovie;
    const scrapeKumo = kumo.scrapeMovie;

    let activeResolves = 0;
    let peakResolves = 0;
    const proxiedFetcher = vi.fn(async (url: string) => {
      if (url === "https://player.vumeto.live/embed/movie/550") {
        return '<meta name="vumeto-session" content="session-token" data-providers="streamm4u,uwu">';
      }
      if (url.includes("/_player/resolve")) {
        activeResolves += 1;
        peakResolves = Math.max(peakResolves, activeResolves);
        await new Promise((resolve) => setTimeout(resolve, 10));
        activeResolves -= 1;
        const name = url.includes("provider=uwu") ? "uwu" : "flux";
        return { sources: [{ url: `https://media.vumeto.live/${name}.m3u8`, type: "hls" }] };
      }
      throw new Error(`unexpected request ${url}`);
    });
    const context = {
      media: { type: "movie", tmdbId: "550", title: "Fight Club", releaseYear: 1999 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrapeFlux>[0];

    const outputs = await Promise.all([scrapeFlux(context), scrapeKumo(context)]);

    expect(peakResolves).toBe(1);
    expect(outputs.every((output) => (output.stream ?? []).length > 0)).toBe(true);
  });

  it("exposes the Vumeto source set with movie and show entries and unique ranks", () => {
    resetSourceHealthForTests();
    expect(extractVumetoSession('<meta name="vumeto-session" content="abc">')).toBe("abc");
    expect(extractVumetoSession("<html></html>")).toBeNull();

    const sources = getLocalSources();
    expect(sources.map((source) => source.id)).toEqual(
      expect.arrayContaining([
        "vidfast",
        "uwu",
        "streamm4u",
        "vidy-miami",
        "moviebox-0930",
        "vidrift",
        "8stream",
        "soapertv",
        "vidlink",
        "meowtv",
        "meowtv-peak",
        "meowtv-febbox",
        "cinejoy",
        "vidzee",
        "vumeto-scan",
        "zendub",
        "vidnest-alfa",
        "vidnest-beta",
        "vidprime-echo",
        "vidprime-pulse",
        "vidprime-quasar",
        "tizen-allinone-vidrock",
        "cb-vidrock",
      ]),
    );
    expect(sources.map((source) => source.id)).not.toEqual(
      expect.arrayContaining(["cinelite-vault", "hdmoviepoint", "zensub", "aniembed", "kurage-sub"]),
    );

    expect(sources.find((source) => source.id === "vidfast")?.mediaTypes).toEqual(["movie", "show"]);
    expect(sources.find((source) => source.id === "vidy-miami")?.mediaTypes).toEqual(["movie", "show"]);
    expect(sources.find((source) => source.id === "vidlink")?.mediaTypes).toEqual(["movie", "show"]);
    expect(sources.find((source) => source.id === "meowtv")?.mediaTypes).toEqual(["movie", "show"]);
    expect(sources.find((source) => source.id === "cinejoy")?.mediaTypes).toEqual(["movie", "show"]);
    expect(sources.find((source) => source.id === "vidzee")?.mediaTypes).toEqual(["movie", "show"]);
    expect(sources.find((source) => source.id === "vumeto-scan")?.mediaTypes).toEqual(["movie", "show"]);
    expect(sources.find((source) => source.id === "zendub")?.mediaTypes).toEqual(["movie", "show"]);
    expect(new Set(sources.map((source) => source.rank)).size).toBe(sources.length);
    expect(sources.find((source) => source.id === "8stream")?.rank).toBeGreaterThan(sources.find((source) => source.id === "vidrift")!.rank);
    expect(sources.find((source) => source.id === "soapertv")?.rank).toBeGreaterThan(sources.find((source) => source.id === "vidrift")!.rank);
    expect(sources.find((source) => source.id === "8stream")?.rank).toBeGreaterThan(sources.find((source) => source.id === "vidfast")!.rank);
    expect(sources.map((source) => source.id)).not.toContain("stream-library");
    const ids = sources.map((source) => source.id);
    expect(ids.slice(0, 5)).toEqual(["vidnest-alfa", "vidprime-echo", "tizen-allinone-vidrock", "cb-vidrock", "vidprime-pulse"]);
    expect(sources.find((source) => source.id === "vidnest-alfa")?.rank).toBeGreaterThan(
      sources.find((source) => source.id === "vidnest-beta")!.rank,
    );
    expect(sources.find((source) => source.id === "vidnest-beta")?.rank).toBeGreaterThan(
      sources.find((source) => source.id === "cinejoy")!.rank,
    );
    expect(ids.indexOf("movy")).toBeLessThan(ids.indexOf("vidrock-atlas"));
    expect(ids.indexOf("videasy")).toBeLessThan(ids.indexOf("vidrock-atlas"));
    expect(ids.indexOf("vidlink")).toBeLessThan(ids.indexOf("vidrift"));
    expect(ids.indexOf("movy")).toBeLessThan(ids.indexOf("vidfast"));
    const scores = sources.map((source) => sourcePriorityScore(source.id, source.rank));
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(getLocalEmbeds().find((embed) => embed.id === "zen")?.name).toBe("Zen");
  });

  it("keeps the top-tier ledger ordered, documented and reflected in the live catalog", () => {
    resetSourceHealthForTests();
    const recordIds = SOURCE_TIER_RECORD.flatMap((group) => group.sources.map((entry) => entry.id));
    expect(new Set(recordIds).size).toBe(recordIds.length);
    expect(recordIds).toContain("vidnest-alfa");
    expect(recordIds).toContain("cinejoy");
    expect(SOURCE_TIER_RECORD.every((group) => group.sources.every((entry) => entry.note.length > 0))).toBe(true);
    const ranks = SOURCE_TIER_RECORD.flatMap((group) => group.sources.map((entry) => entry.rank));
    expect(ranks).toEqual([...ranks].sort((a, b) => b - a));
    const sources = getLocalSources();
    const byId = new Map(sources.map((source) => [source.id, source]));
    for (const entry of SOURCE_TIER_RECORD.flatMap((group) => group.sources)) {
      expect(byId.get(entry.id)?.rank).toBe(entry.rank);
      expect(curatedSourceRanks[entry.id]).toBe(entry.rank);
    }
  });

  it("scrapes Zen anime embeds from aniembed.se through the AnimeX source API", async () => {
    const embed = getLocalEmbeds().find((provider) => provider.id === "zen");
    if (!embed) throw new Error("Zen embed is unavailable");

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce({
        type: "data",
        nodes: [null, { type: "data", data: [{ id: 3 }, "solo-leveling-cgjkx", 151807] }],
      })
      .mockResolvedValueOnce({
        sources: [{ quality: "auto", type: "application/vnd.apple.mpegurl", url: "https://s-91.megavid.se/i/abc/s/deeznuts.txt" }],
        headers: { Referer: "https://animex.one/" },
      });
    const context = {
      url: "https://aniembed.se/e/151807/1?lang=sub&autoplay=1",
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof embed.scrape>[0];

    const output = await embed.scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://aniembed.se/e/151807/1/__data.json?lang=sub", {
      headers: { Referer: "https://aniembed.se/" },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(
      2,
      "https://pp.animex.one/rest/api/sources?id=solo-leveling-cgjkx&epNum=1&type=sub&providerId=nero",
      { headers: { Referer: "https://aniembed.se/" } },
    );

    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("Zen embed stream is missing");
    expect(stream.id).toBe("primary");
    expect(decodeURIComponent(stream.playlist)).toContain("https://s-91.megavid.se/i/abc/s/deeznuts.txt");
  });

  it("uses the newly discovered AnimeX providers as fallbacks", async () => {
    const embed = getLocalEmbeds().find((provider) => provider.id === "zen");
    if (!embed) throw new Error("Zen embed is unavailable");
    const proxiedFetcher = vi.fn(async (url: string) => {
      if (url.includes("__data.json")) return { nodes: [{ id: "one-punch-man-jbksu" }] };
      if (url.includes("providerId=sora")) {
        return {
          sources: [{ url: "https://hls.krussdomi.com/manifest/abc/master.m3u8", type: "video/mpegurl" }],
          headers: { Referer: "https://kaa.lt/", "User-Agent": "Android player" },
        };
      }
      if (url.includes("providerId=")) throw new Error("not available");
      return "#EXTM3U\n#EXTINF:8,\nseg.ts";
    });
    const output = await embed.scrape({
      url: "https://aniembed.se/e/21087/1?lang=sub&autoplay=1",
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof embed.scrape>[0]);
    const stream = output.stream?.find((entry) => entry.type === "hls");
    if (!stream) throw new Error("Anime fallback stream is missing");
    const playlist = new URL(decodeURIComponent(stream.playlist));
    expect(playlist.searchParams.get("referer")).toBe("https://kaa.lt/");
    expect(playlist.searchParams.get("user-agent")).toBe("Android player");
    expect(proxiedFetcher.mock.calls.some(([url]) => String(url).includes("providerId=sora"))).toBe(true);
  });

  it("scrapes VidRift streams through its boot token and source lookup", async () => {
    const source = getLocalSources().find((provider) => provider.id === "vidrift");
    if (!source?.scrapeMovie) throw new Error("VidRift source is unavailable");
    const scrape = source.scrapeMovie;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce({ meta: { playbackToken: "boot-token" } })
      .mockResolvedValueOnce({
        streams: [{ url: "/api/orion/abc123/master.m3u8", type: "hls", name: "Orion · Hindi" }],
      });
    const context = {
      media: { type: "movie", tmdbId: "27205", title: "Inception", releaseYear: 2010 },
      fetcher: proxiedFetcher,
      proxiedFetcher: vi.fn(),
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(1, "https://embed.vidrift.net/api/boot/movie/27205", {
      headers: { Referer: "https://embed.vidrift.net/" },
    });
    expect(proxiedFetcher).toHaveBeenNthCalledWith(
      2,
      "https://embed.vidrift.net/api/source/movie/27205?token=boot-token&provider=orion&parent=",
      { headers: { Referer: "https://embed.vidrift.net/" } },
    );

    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("VidRift stream is missing");
    expect(stream.id).toBe("primary");
    expect(decodeURIComponent(stream.playlist)).toContain("https://embed.vidrift.net/api/orion/abc123/master.m3u8");
  });

  it("uses VidRift's bootstrap streams and hinted provider for new releases", async () => {
    const source = getLocalSources().find((provider) => provider.id === "vidrift");
    if (!source?.scrapeMovie) throw new Error("VidRift source is unavailable");
    const scrape = source.scrapeMovie;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce({
        meta: {
          playbackToken: "boot-token",
          hint: "lyra",
          off: ["vela"],
          bigbangUrl: "https://cdn.example/bigbang/master.m3u8?cdn=s3",
        },
      })
      .mockResolvedValueOnce({
        streams: [{ url: "/api/lyra/abc/index.m3u8", type: "hls", name: "Lyra · Hindi" }],
      });
    const context = {
      media: { type: "movie", tmdbId: "1003596", title: "Avengers: Doomsday", releaseYear: 2026 },
      fetcher: proxiedFetcher,
      proxiedFetcher: vi.fn(),
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher).toHaveBeenNthCalledWith(
      2,
      "https://embed.vidrift.net/api/source/movie/1003596?token=boot-token&provider=lyra&parent=",
      { headers: { Referer: "https://embed.vidrift.net/" } },
    );
    const playlists = (output.stream ?? []).map((stream) => (stream.type === "hls" ? decodeURIComponent(stream.playlist) : ""));
    expect(playlists[0]).toContain("https://cdn.example/bigbang/master.m3u8?cdn=s3");
    expect(playlists[1]).toContain("https://embed.vidrift.net/api/lyra/abc/index.m3u8");
  });

  it("uses VidRift's Orion bootstrap streams when the per-provider lookup is refused", async () => {
    const source = getLocalSources().find((provider) => provider.id === "vidrift");
    if (!source?.scrapeShow) throw new Error("VidRift source is unavailable");
    const scrape = source.scrapeShow;

    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({
        meta: {
          playbackToken: "boot-token",
          orionStreams: [
            { url: "https://e1.saltmeadow.link/api/orion/abc/video.mp4", type: "mp4", name: "Orion · Original" },
            { url: "https://e1.saltmeadow.link/api/orion/def/video.mp4", type: "mp4", name: "Orion · Brazilian Portuguese" },
          ],
        },
      })
      .mockRejectedValue(new Error("Forbidden"));
    const context = {
      media: {
        type: "show",
        tmdbId: "4605",
        title: "The Suite Life of Zack & Cody",
        releaseYear: 2005,
        season: { number: 3, tmdbId: "14031" },
        episode: { number: 2, tmdbId: "333520" },
      },
      fetcher,
      proxiedFetcher: vi.fn(),
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(output.stream).toHaveLength(2);
    const [original, dub] = output.stream ?? [];
    if (original?.type !== "file" || dub?.type !== "file") throw new Error("VidRift file streams are missing");
    const originalUrl = decodeURIComponent(original.qualities.unknown?.url ?? "");
    expect(originalUrl).toContain("https://e1.saltmeadow.link/api/orion/abc/video.mp4");
    expect(originalUrl).toContain("referer=https://embed.vidrift.net/");
    expect(originalUrl).toContain("origin=https://embed.vidrift.net");
    const dubUrl = decodeURIComponent(dub.qualities.unknown?.url ?? "");
    expect(dubUrl).toContain("https://e1.saltmeadow.link/api/orion/def/video.mp4");
  });

  it("resolves Vumeto providers the player lists for a title and retries an empty answer", async () => {
    const source = getLocalSources().find((provider) => provider.id === "streamm4u");
    if (!source?.scrapeMovie) throw new Error("Vumeto source is unavailable");
    const scrape = source.scrapeMovie;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce('<meta name="vumeto-session" content="session-token" data-providers="streamm4u,uwu">')
      .mockResolvedValueOnce({ sources: [{ url: "/media/fresh/stream.mp4", type: "video/mp4", label: "1080p", language: "Original", subtitles: [] }] });
    const context = {
      media: { type: "movie", tmdbId: "1003596", title: "Avengers: Doomsday", releaseYear: 2026 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(output.stream?.[0]).toMatchObject({
      type: "file",
      qualities: { unknown: { type: "mp4" } },
    });
    const fileStream = output.stream?.[0];
    if (fileStream?.type !== "file") throw new Error("Vumeto file stream is missing");
    const fileUrl = decodeURIComponent(fileStream.qualities.unknown?.url ?? "");
    expect(fileUrl).toContain("https://player.vumeto.live/media/fresh/stream.mp4");
    expect(fileUrl).toContain("sec-fetch-dest=video");
    expect(fileUrl).toContain("sec-fetch-mode=no-cors");
    expect(fileUrl).toContain("sec-fetch-site=same-origin");
  });

  it("skips Vumeto providers the player does not list for the title", async () => {
    const source = getLocalSources().find((provider) => provider.id === "streamm4u");
    if (!source?.scrapeMovie) throw new Error("Vumeto source is unavailable");
    const scrape = source.scrapeMovie;

    const proxiedFetcher = vi
      .fn()
      .mockResolvedValueOnce('<meta name="vumeto-session" content="session-token" data-providers="musical,uwu">');
    const context = {
      media: { type: "movie", tmdbId: "1003596", title: "Avengers: Doomsday", releaseYear: 2026 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    await expect(scrape(context)).rejects.toThrow("Provider not available for this title");
    expect(proxiedFetcher).toHaveBeenCalledTimes(1);
  });

  it("offers LookMovie and VidSpeed on Netlify for per-title media checks", () => {
    vi.stubGlobal("window", { location: new URL("https://example.netlify.app/") });
    try {
      const ids = getLocalSources().map((entry) => entry.id);
      expect(ids).toEqual(expect.arrayContaining(["8stream", "soapertv", "vidlink"]));
      expect(ids).not.toContain("vidrift");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps distinct backup qualities for Welcome Home Roscoe Jenkins", async () => {
    const scrape = getLocalSources().find((provider) => provider.id === "8stream")?.scrapeMovie;
    if (!scrape) throw new Error("Movie scraper missing");
    const primary = "https://media.example/movie/1080.m3u8";
    const backup = "https://media.example/movie/720.m3u8";
    const proxiedFetcher = vi.fn()
      .mockResolvedValueOnce({ items: [{ id_movie: 42, tmdb_id: 13490 }] })
      .mockResolvedValueOnce({ streams: { "1080p": primary, "720p": backup, auto: primary } })
      .mockResolvedValueOnce("#EXTM3U\n#EXTINF:8,\nfirst.ts");
    const result = await scrape({
      media: { type: "movie", tmdbId: "13490", title: "Welcome Home Roscoe Jenkins", releaseYear: 2008 },
      proxiedFetcher, progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0]);
    expect(result.stream?.map((item) => item.type === "hls" && new URL(item.playlist).searchParams.get("destination"))).toEqual([primary, backup]);
  });

  it("falls back to a shorter LookMovie search when the full title finds nothing", async () => {
    const source = getBuiltinSources().find((provider) => provider.id === "8stream");
    if (!source?.scrapeMovie) throw new Error("LookMovie source is unavailable");
    const scrape = applySourceOverrides(source).scrapeMovie;
    if (!scrape) throw new Error("LookMovie movie scraper is unavailable");

    const proxiedFetcher = vi.fn(async (url: string) => {
      const request = new URL(url);
      if (request.pathname === "/v1/movies" && request.searchParams.get("filters[q]")) {
        if (request.searchParams.get("filters[q]") !== "Dune") return { items: [] };
        return { items: [{ id_movie: 777, tmdb_prefix: 438631, imdb_id: "1160419", title: "Dune", year: 2021 }] };
      }
      if (request.pathname === "/v1/movies/view") {
        return { streams: { "1080p": "https://media.example/dune.m3u8" }, subtitles: [] };
      }
      return "#EXTM3U\n#EXT-X-VERSION:3";
    });
    const context = {
      media: { type: "movie", tmdbId: "438631", imdbId: "tt1160419", title: "Dune: Part One", releaseYear: 2021 },
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(proxiedFetcher.mock.calls[0][0]).toBe("https://lmscript.xyz/v1/movies?filters%5Bq%5D=Dune%3A+Part+One");
    expect(proxiedFetcher.mock.calls[1][0]).toBe("https://lmscript.xyz/v1/movies?filters%5Bq%5D=Dune");
    expect(output.stream?.[0]).toMatchObject({ type: "hls" });
  });

  it("normalizes partial scraper output so sources always expose an embed list", () => {
    const stream = {
      id: "primary",
      type: "hls",
      playlist: "https://media.example/master.m3u8",
      flags: ["cors-allowed"],
      captions: [],
    };
    expect(normalizeSourceOutput({ stream: [stream] } as any)).toEqual({ stream: [stream], embeds: [] });
    expect(() => normalizeSourceOutput(undefined)).toThrow(NotFoundError);
  });

  it("reads the sub and dub AnimeX providers the aniembed page offers", () => {
    expect(extractAniEmbedProviders(aniEmbedPageData, "sub")).toEqual(["nero", "yuki", "zuna", "sora"]);
    expect(extractAniEmbedProviders(aniEmbedPageData, "dub")).toEqual(["nero", "yuki", "sora"]);
    expect(extractAniEmbedProviders({ nodes: [{ id: "one-punch-man-jbksu" }] }, "sub")).toEqual([]);
    expect(extractAniEmbedProviders(null, "dub")).toEqual([]);
  });

  it("picks the right AniList entry for a title and type", () => {
    const opm = pickAniListMatch(
      [
        { id: 153800, title: { romaji: "One Punch Man 3", english: "One Punch Man 3" }, seasonYear: 2025, format: "TV" },
        { id: 21087, title: { romaji: "One Punch Man", english: "One-Punch Man" }, seasonYear: 2015, format: "TV", episodes: 12 },
        { id: 21416, title: { romaji: "One Punch Man OVA" }, seasonYear: 2016, format: "OVA" },
      ],
      "One-Punch Man",
      2015,
      "show",
    );
    expect(opm?.id).toBe(21087);

    const aot = pickAniListMatch(
      [
        { id: 110277, title: { romaji: "Shingeki no Kyojin: The Final Season" }, seasonYear: 2021, format: "TV" },
        { id: 16498, title: { romaji: "Shingeki no Kyojin", english: "Attack on Titan" }, seasonYear: 2013, format: "TV" },
      ],
      "Attack on Titan",
      2013,
      "show",
    );
    expect(aot?.id).toBe(16498);
    expect(pickAniListMatch([], "One-Punch Man", 2015, "show")).toBeNull();
  });

  it("falls back to AniList when Vumeto has no aniembed reply for an anime title", async () => {
    resetAniEmbedCacheForTests();
    const source = getLocalSources().find((provider) => provider.id === "zendub");
    if (!source?.scrapeShow) throw new Error("Zen Dub source is unavailable");
    const scrape = source.scrapeShow;

    const proxiedFetcher = vi.fn(async (url: string) => {
      if (url.startsWith("https://player.vumeto.live/embed/")) {
        return '<meta name="vumeto-session" content="session-token" data-providers="stream-library,aniembed">';
      }
      if (url.includes("player.vumeto.live/_player/resolve")) {
        return { sources: [], pendingProviders: [] };
      }
      if (url.includes("aniembed.se/e/21087/1/__data.json?lang=dub")) return aniEmbedPageData;
      if (url.includes("providerId=nero")) {
        return {
          sources: [{ quality: "auto", type: "application/vnd.apple.mpegurl", url: "https://s-91.megavid.se/i/abc/s/deeznuts.txt" }],
          headers: { Referer: "https://animex.one/" },
        };
      }
      if (url.includes("providerId=")) throw new Error("not available");
      return "#EXTM3U\n#EXTINF:8,\nseg.ts";
    });
    const fetcher = vi.fn(async () => ({
      data: {
        Page: {
          media: [
            { id: 153800, title: { romaji: "One Punch Man 3", english: "One Punch Man 3" }, seasonYear: 2025, format: "TV" },
            { id: 21087, title: { romaji: "One Punch Man", english: "One-Punch Man" }, seasonYear: 2015, format: "TV", episodes: 12 },
          ],
        },
      },
    }));
    const context = {
      media: {
        type: "show",
        tmdbId: "63926",
        imdbId: "tt4508902",
        title: "One-Punch Man",
        releaseYear: 2015,
        originalLanguage: "ja",
        season: { number: 1, tmdbId: "74804" },
        episode: { number: 1, tmdbId: "1153785" },
      },
      fetcher,
      proxiedFetcher,
      progress: vi.fn(),
    } as unknown as Parameters<typeof scrape>[0];

    const output = await scrape(context);

    expect(fetcher).toHaveBeenCalledWith(
      "https://graphql.anilist.co",
      expect.objectContaining({ method: "POST" }),
    );
    const searchBody = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body));
    expect(searchBody.variables.search).toBe("One-Punch Man");
    const calls = proxiedFetcher.mock.calls.map(([url]) => String(url));
    expect(calls.some((url) => url.includes("aniembed.se/e/21087/1/__data.json?lang=dub"))).toBe(true);
    expect(calls.some((url) => url.includes("providerId=anmx"))).toBe(false);
    const stream = output.stream?.[0];
    if (stream?.type !== "hls") throw new Error("Zen Dub anime stream is missing");
    expect(decodeURIComponent(stream.playlist)).toContain("https://s-91.megavid.se/i/abc/s/deeznuts.txt");
    expect(stream.captions).toEqual([]);
  });
});
