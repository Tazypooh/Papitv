import { beforeEach, describe, expect, it, vi } from "vitest";

import { STREAM_UNAVAILABLE } from "@/backend/providers/checkStream";
import {
  extractEmbedTargets,
  probeRecipe,
  refreshSourceScout,
  scoutInternals,
  scoutRecipes,
  type ScoutRecipe,
} from "@/backend/providers/sourceScout";

const movieSample = scoutInternals.discoverySamples.movie;
const showSample = scoutInternals.discoverySamples.show;

const genericRecipe: ScoutRecipe = {
  id: "scout-test-html",
  name: "Test HTML",
  rank: 620,
  kind: "html",
  movieUrl: "https://embed.example/movie/{tmdbId}",
  showUrl: "https://embed.example/tv/{tmdbId}/{season}/{episode}",
};

const apiRecipe: ScoutRecipe = {
  id: "scout-test-api",
  name: "Test API",
  rank: 621,
  kind: "api",
  movieUrl: "https://api.example/movie/{tmdbId}?s={server}",
  showUrl: "https://api.example/tv/{tmdbId}/{season}/{episode}?s={server}",
  servers: ["one", "two"],
  jsonUrlPath: "data.url",
};

describe("source scout", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("extracts media and nested iframe URLs from ordinary and escaped HTML", () => {
    const html = `<iframe src="/player/abc?x=1"></iframe>
      <script>var u = "https:\\/\\/cdn.example\\/movie.m3u8?a=1\\u0026b=2"; var p = "https://cdn.example/poster.jpg";</script>`;
    const targets = extractEmbedTargets(html, "https://embed.example/movie/1");
    expect(targets.frames).toEqual(["https://embed.example/player/abc?x=1"]);
    expect(targets.media).toEqual(["https://cdn.example/movie.m3u8?a=1&b=2"]);
  });

  it("follows an iframe and returns a proxied HLS stream", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("embed.example/movie/603")) return '<iframe src="https://player.example/e/abc"></iframe>';
      if (url.includes("player.example/e/abc")) return '<script>sources: [{file: "https://cdn.example/hls/master.m3u8"}]</script>';
      return "";
    });
    const validate = vi.fn(async (_stream: unknown) => ({ language: "en", tracks: [] }));
    expect(await probeRecipe(genericRecipe, movieSample, fetcher, validate)).toBe(true);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "https://embed.example/movie/603",
      "https://player.example/e/abc",
    ]);
    const stream = validate.mock.calls[0][0] as { playlist?: string };
    expect(new URL(stream.playlist ?? "").searchParams.get("rewrite")).toBe("m3u8");
  });

  it("probes API recipes per server and rejects when validation fails", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("s=one")) return { data: { url: "https://cdn.example/one.m3u8" } };
      return { data: {} };
    });
    const validate = vi.fn(async (_stream: unknown) => ({ language: "en", tracks: [] }));
    expect(await probeRecipe(apiRecipe, movieSample, fetcher, validate)).toBe(true);
    expect(validate).toHaveBeenCalledOnce();

    const failing = vi.fn(async () => STREAM_UNAVAILABLE);
    expect(await probeRecipe(apiRecipe, movieSample, fetcher, failing as never)).toBe(false);
  });

  it("saves working recipes, avoids rescanning within the TTL and serves them as sources", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("api.example")) return { data: { url: "https://cdn.example/master.m3u8" } };
      return "";
    });
    const validate = vi.fn(async (_stream: unknown) => ({ language: "en", tracks: [] }));
    const now = 1_800_000_000_000;
    const result = await refreshSourceScout({ recipes: [apiRecipe], fetcher, validate, now, force: true });
    expect(result.working).toEqual(["scout-test-api"]);
    const stored = JSON.parse(window.localStorage.getItem(scoutInternals.SCOUT_STORAGE_KEY) ?? "{}");
    expect(stored.scannedAt).toBe(now);

    const second = await refreshSourceScout({ recipes: [apiRecipe], fetcher, validate, now: now + 1000 });
    expect(second.working).toEqual(["scout-test-api"]);
    // Movie probe (two servers) plus show probe (two servers); the second refresh uses the cache.
    expect(fetcher).toHaveBeenCalledTimes(4);

    const { getScoutedSources } = await import("@/backend/providers/sourceScout");
    const source = getScoutedSources().find((entry) => entry.id === "scout-test-api");
    expect(source).toMatchObject({ name: "Test API", mediaTypes: ["movie", "show"] });
  });

  it("ships the Vidzee recipe and the configured candidate catalog", () => {
    expect(scoutRecipes.find((recipe) => recipe.id === "vidzee")).toMatchObject({ kind: "api", rank: 654 });
    expect(scoutRecipes.length).toBeGreaterThan(5);
    expect(scoutInternals.mediaTypesFor(genericRecipe)).toEqual(["movie", "show"]);
  });
});
