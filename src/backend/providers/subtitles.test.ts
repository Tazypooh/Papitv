import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  singularProxiedFetch: vi.fn(),
  mwFetch: vi.fn(),
  getProxyUrls: vi.fn(() => ["https://first.example/proxy", "https://second.example/proxy"]),
}));

vi.mock("@/backend/helpers/fetch", () => ({
  singularProxiedFetch: mocks.singularProxiedFetch,
  mwFetch: mocks.mwFetch,
}));

vi.mock("@/utils/proxyUrls", () => ({
  getProxyUrls: mocks.getProxyUrls,
}));

import {
  fetchEnglishCaptions,
  isEnglishSubtitleLanguage,
  legacySubtitleSearchUrl,
  parseLegacySubtitleIndex,
  parseSubtitleIndex,
  subtitleIndexUrl,
} from "@/backend/providers/subtitles";

describe("subtitle helpers", () => {
  it("builds the keyless OpenSubtitles index for movies and episodes", () => {
    expect(subtitleIndexUrl({ type: "movie", title: "The Avengers", releaseYear: 2012, tmdbId: "24428", imdbId: "tt0848228" })).toBe(
      "https://opensubtitles-v3.strem.io/subtitles/movie/tt0848228.json",
    );
    expect(
      subtitleIndexUrl({
        type: "show",
        title: "The Sopranos",
        releaseYear: 1999,
        tmdbId: "1398",
        imdbId: "0848281",
        season: { number: 1, tmdbId: "3617" },
        episode: { number: 1, tmdbId: "62970" },
      }),
    ).toBe("https://opensubtitles-v3.strem.io/subtitles/series/tt0848281:1:1.json");
    expect(subtitleIndexUrl({ type: "movie", title: "No id", releaseYear: 2020, tmdbId: "1" })).toBeNull();
  });

  it("keeps English subtitles only, UTF-8 first and without duplicates", () => {
    const captions = parseSubtitleIndex({
      subtitles: [
        { url: "https://subs.example/a.srt", lang: "por", SubEncoding: "UTF-8" },
        { url: "https://subs.example/b.srt", lang: "eng", SubEncoding: "CP1252" },
        { url: "https://subs.example/c.vtt", lang: "eng", SubEncoding: "UTF-8" },
        { url: "https://subs.example/c.vtt", lang: "eng", SubEncoding: "UTF-8" },
        { url: "https://subs.example/d.srt", lang: "EN" },
        null,
        { lang: "eng" },
      ],
    });

    expect(captions.map((caption) => caption.url)).toEqual([
      "https://subs.example/c.vtt",
      "https://subs.example/b.srt",
      "https://subs.example/d.srt",
    ]);
    expect(captions[0].type).toBe("vtt");
    expect(captions[1].type).toBe("srt");
    expect(captions.every((caption) => caption.language === "en" && caption.hasCorsRestrictions)).toBe(true);
  });

  it("treats malformed payloads as no subtitles", () => {
    expect(parseSubtitleIndex(null)).toEqual([]);
    expect(parseSubtitleIndex({ subtitles: "nope" })).toEqual([]);
    expect(isEnglishSubtitleLanguage("eng")).toBe(true);
    expect(isEnglishSubtitleLanguage("en-US")).toBe(true);
    expect(isEnglishSubtitleLanguage("ger")).toBe(false);
  });

  it("builds legacy OpenSubtitles search URLs for movies and episodes", () => {
    expect(
      legacySubtitleSearchUrl({
        type: "show",
        title: "One-Punch Man",
        releaseYear: 2015,
        tmdbId: "63926",
        imdbId: "tt4508902",
        season: { number: 1, tmdbId: "74804" },
        episode: { number: 1, tmdbId: "1153785" },
      }),
    ).toBe("https://rest.opensubtitles.org/search/episode-1/imdbid-4508902/season-1/sublanguageid-eng");
    expect(
      legacySubtitleSearchUrl({ type: "movie", title: "The Matrix", releaseYear: 1999, tmdbId: "603", imdbId: "0133093" }),
    ).toBe("https://rest.opensubtitles.org/search/imdbid-0133093/sublanguageid-eng");
    expect(legacySubtitleSearchUrl({ type: "movie", title: "No id", releaseYear: 2020, tmdbId: "1" })).toBeNull();
  });

  it("keeps English legacy OpenSubtitles results and drops duplicates and other languages", () => {
    const captions = parseLegacySubtitleIndex([
      {
        SubDownloadLink: "https://dl.opensubtitles.org/en/download/src-api/x/filead/1.gz",
        SubLanguageID: "eng",
        SubFileName: "opm.ass",
      },
      { SubDownloadLink: "https://dl.opensubtitles.org/en/download/src-api/x/filead/2.gz", SubLanguageID: "spa" },
      {
        SubDownloadLink: "https://dl.opensubtitles.org/en/download/src-api/x/filead/1.gz",
        SubLanguageID: "eng",
      },
      { SubDownloadLink: "https://dl.opensubtitles.org/en/download/src-api/x/filead/3.gz", SubLanguageID: "en" },
      null,
      { SubLanguageID: "eng" },
    ]);

    expect(captions.map((caption) => caption.url)).toEqual([
      "https://dl.opensubtitles.org/en/download/src-api/x/filead/1.gz",
      "https://dl.opensubtitles.org/en/download/src-api/x/filead/3.gz",
    ]);
    expect(captions[0]).toMatchObject({ type: "srt", language: "en", hasCorsRestrictions: true });
  });

  it("falls back to the next proxy when the subtitle index lookup fails", async () => {
    mocks.singularProxiedFetch.mockReset();
    mocks.singularProxiedFetch.mockImplementation(async (proxyUrl: string, url: string) => {
      if (url.includes("opensubtitles-v3.strem.io")) {
        if (proxyUrl.startsWith("https://first.example")) throw new Error("proxy down");
        return {
          subtitles: [{ url: "https://subs.example/en.srt", lang: "eng", SubEncoding: "UTF-8" }],
        };
      }
      throw new Error("legacy index down");
    });

    const captions = await fetchEnglishCaptions({
      type: "movie",
      title: "The Matrix",
      releaseYear: 1999,
      tmdbId: "603",
      imdbId: "tt0133093",
    });

    expect(captions).toHaveLength(1);
    expect(captions[0].url).toBe("https://subs.example/en.srt");
    const stremioCalls = mocks.singularProxiedFetch.mock.calls.filter(([, url]) =>
      String(url).includes("opensubtitles-v3.strem.io"),
    );
    expect(stremioCalls.map(([proxy]) => proxy)).toEqual([
      "https://first.example/proxy",
      "https://second.example/proxy",
    ]);
  });

  it("merges both subtitle indexes for an anime episode", async () => {
    mocks.singularProxiedFetch.mockReset();
    mocks.singularProxiedFetch.mockImplementation(async (_proxyUrl: string, url: string) => {
      if (url.includes("opensubtitles-v3.strem.io")) {
        return { subtitles: [{ url: "https://subs.example/stremio.srt", lang: "eng", SubEncoding: "UTF-8" }] };
      }
      if (url.includes("rest.opensubtitles.org")) {
        return [
          {
            SubDownloadLink: "https://dl.opensubtitles.org/en/download/src-api/x/filead/1.gz",
            SubLanguageID: "eng",
            SubFileName: "opm.ass",
          },
          {
            SubDownloadLink: "https://dl.opensubtitles.org/en/download/src-api/x/filead/2.gz",
            SubLanguageID: "spa",
          },
          {
            SubDownloadLink: "https://dl.opensubtitles.org/en/download/src-api/x/filead/3.gz",
            SubLanguageID: "eng",
          },
        ];
      }
      return [];
    });

    const captions = await fetchEnglishCaptions({
      type: "show",
      title: "One-Punch Man",
      releaseYear: 2015,
      tmdbId: "63926",
      imdbId: "tt4508902",
      season: { number: 1, tmdbId: "74804" },
      episode: { number: 1, tmdbId: "1153785" },
    });

    expect(captions.map((caption) => caption.url)).toEqual([
      "https://subs.example/stremio.srt",
      "https://dl.opensubtitles.org/en/download/src-api/x/filead/1.gz",
      "https://dl.opensubtitles.org/en/download/src-api/x/filead/3.gz",
    ]);
    expect(captions[1]).toMatchObject({ type: "srt", language: "en", hasCorsRestrictions: true });
  });

  it("keeps only the highest rated English subtitles, ranked by OpenSubtitles quality", async () => {
    mocks.singularProxiedFetch.mockReset();
    mocks.singularProxiedFetch.mockImplementation(async (_proxyUrl: string, url: string) => {
      if (url.includes("opensubtitles-v3.strem.io")) {
        return {
          subtitles: [
            { id: "1", url: "https://subs.example/bad.srt", lang: "eng", SubEncoding: "UTF-8", releaseGroup: "BAD", releaseFormat: "HDTV" },
            { id: "2", url: "https://subs.example/best.srt", lang: "eng", SubEncoding: "UTF-8", releaseGroup: "SiGMA", releaseFormat: "WEB-DL" },
            { id: "3", url: "https://subs.example/ok.srt", lang: "eng", SubEncoding: "CP1252" },
          ],
        };
      }
      return [
        {
          IDSubtitle: "2",
          SubDownloadLink: "https://dl.opensubtitles.org/2.gz",
          SubLanguageID: "eng",
          SubBad: "0",
          SubRating: "10.0",
          SubSumVotes: "1",
          SubDownloadsCnt: "23760",
          Score: "33.2",
          SubEncoding: "UTF-8",
          InfoReleaseGroup: "SiGMA",
          SubFormat: "srt",
        },
        {
          IDSubtitle: "1",
          SubDownloadLink: "https://dl.opensubtitles.org/1.gz",
          SubLanguageID: "eng",
          SubBad: "1",
          SubRating: "0.0",
          SubSumVotes: "0",
          SubDownloadsCnt: "10",
          Score: "2.0",
          SubEncoding: "ASCII",
        },
        {
          IDSubtitle: "3",
          SubDownloadLink: "https://dl.opensubtitles.org/3.gz",
          SubLanguageID: "eng",
          SubBad: "0",
          SubRating: "7.0",
          SubSumVotes: "4",
          SubDownloadsCnt: "5000",
          Score: "12.0",
          SubEncoding: "CP1252",
        },
      ];
    });

    const captions = await fetchEnglishCaptions({
      type: "movie",
      title: "Ranked Subtitles",
      releaseYear: 2002,
      tmdbId: "999",
      imdbId: "tt0000001",
    });

    expect(captions.map((caption) => caption.url)).toEqual([
      "https://subs.example/best.srt",
      "https://subs.example/ok.srt",
      "https://subs.example/bad.srt",
    ]);
    expect((captions[0] as { label?: string }).label).toBe("SiGMA · 10.0★");
  });

  it("still returns the other index when one fails and caches the lookup", async () => {
    mocks.singularProxiedFetch.mockReset();
    mocks.singularProxiedFetch.mockImplementation(async (_proxyUrl: string, url: string) => {
      if (url.includes("opensubtitles-v3.strem.io")) throw new Error("stremio index down");
      return [
        {
          SubDownloadLink: "https://dl.opensubtitles.org/en/download/src-api/x/filead/9.gz",
          SubLanguageID: "eng",
        },
      ];
    });

    const media = {
      type: "show" as const,
      title: "Jujutsu Kaisen",
      releaseYear: 2020,
      tmdbId: "95479",
      imdbId: "tt12343534",
      season: { number: 1, tmdbId: "1" },
      episode: { number: 1, tmdbId: "2" },
    };
    const first = await fetchEnglishCaptions(media);
    expect(first.map((caption) => caption.url)).toEqual([
      "https://dl.opensubtitles.org/en/download/src-api/x/filead/9.gz",
    ]);
    const callsAfterFirst = mocks.singularProxiedFetch.mock.calls.length;
    const second = await fetchEnglishCaptions(media);
    expect(second).toHaveLength(1);
    expect(mocks.singularProxiedFetch.mock.calls.length).toBe(callsAfterFirst);
  });
});
