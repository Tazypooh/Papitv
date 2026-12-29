import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TMDBContentTypes } from "@/backend/metadata/types/tmdb";

vi.mock("@/backend/helpers/fetch", () => ({
  mwFetch: vi.fn(),
}));

async function setup() {
  (window as unknown as { __CONFIG__: Record<string, string> }).__CONFIG__ = {
    VITE_TMDB_READ_API_KEY: "test-key",
  };
  vi.resetModules();
  const fetchModule = await import("@/backend/helpers/fetch");
  const tmdb = await import("@/backend/metadata/tmdb");
  return {
    mwFetch: fetchModule.mwFetch as unknown as ReturnType<typeof vi.fn>,
    tmdb,
  };
}

describe("TMDB host fallback", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps regional listings separate while sharing the title request", async () => {
    const { mwFetch, tmdb } = await setup();
    const offer = { provider_id: 43, provider_name: "STARZ", display_priority: 2 };
    mwFetch.mockResolvedValueOnce({ results: { US: { flatrate: [offer] } } });
    await expect(tmdb.getWatchOffers("movie", "13490", "US")).resolves.toEqual({ flatrate: [offer] });
    await expect(tmdb.getWatchOffers("movie", "13490", "GB")).resolves.toEqual({});
    expect(mwFetch).toHaveBeenCalledWith("/movie/13490/watch/providers", expect.anything());
    expect(mwFetch).toHaveBeenCalledTimes(1);
  });

  it("uses the first host alone when it answers", async () => {
    const { mwFetch, tmdb } = await setup();
    mwFetch.mockResolvedValueOnce({ id: 1, title: "Fast" });

    await expect(tmdb.getMediaDetails("1", TMDBContentTypes.MOVIE)).resolves.toEqual({ id: 1, title: "Fast" });
    expect(mwFetch).toHaveBeenCalledTimes(1);
    expect(mwFetch.mock.calls[0][1]).toMatchObject({ baseURL: "https://api.themoviedb.org/3" });
  });

  it("tries the mirror host straight away when the first host refuses", async () => {
    const { mwFetch, tmdb } = await setup();
    mwFetch.mockRejectedValueOnce(new Error("blocked")).mockResolvedValueOnce({ id: 2, title: "Mirror" });

    await expect(tmdb.getMediaDetails("2", TMDBContentTypes.MOVIE)).resolves.toEqual({ id: 2, title: "Mirror" });
    expect(mwFetch).toHaveBeenCalledTimes(2);
    expect(mwFetch.mock.calls[1][1]).toMatchObject({ baseURL: "https://api.tmdb.org/3" });
  });

  it("races the mirror host when the first host stalls", async () => {
    vi.useFakeTimers();
    const { mwFetch, tmdb } = await setup();
    mwFetch.mockImplementation((_url: string, options: { baseURL?: string; signal?: AbortSignal }) => {
      if (options.baseURL?.includes("api.tmdb.org")) return Promise.resolve({ id: 3, title: "Raced" });
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    });

    const promise = tmdb.getMediaDetails("3", TMDBContentTypes.MOVIE);
    await vi.advanceTimersByTimeAsync(800);

    await expect(promise).resolves.toEqual({ id: 3, title: "Raced" });
    expect(mwFetch).toHaveBeenCalledTimes(2);
    expect(mwFetch.mock.calls[1][1]).toMatchObject({ baseURL: "https://api.tmdb.org/3" });
  });

  it("rejects once both hosts have failed", async () => {
    const { mwFetch, tmdb } = await setup();
    mwFetch.mockRejectedValue(new Error("offline"));

    await expect(tmdb.getMediaDetails("4", TMDBContentTypes.MOVIE)).rejects.toThrow("offline");
    expect(mwFetch).toHaveBeenCalledTimes(2);
  });

  it("reuses stored details on the next visit without touching the network", async () => {
    const first = await setup();
    first.mwFetch.mockResolvedValueOnce({
      id: 9,
      title: "Cached",
      overview: "stored",
      credits: {
        cast: [{ id: 1, name: "Lead", profile_path: null }],
        crew: [{ id: 2, name: "Director", job: "Director", profile_path: null }],
      },
    });
    await expect(first.tmdb.getMediaDetails("9", TMDBContentTypes.MOVIE)).resolves.toMatchObject({ title: "Cached" });

    first.mwFetch.mockReset();
    const second = await setup();
    second.mwFetch.mockRejectedValue(new Error("should not be called"));
    await expect(second.tmdb.getMediaDetails("9", TMDBContentTypes.MOVIE)).resolves.toMatchObject({
      title: "Cached",
      credits: { cast: [{ name: "Lead" }], crew: [{ name: "Director" }] },
    });
    expect(second.mwFetch).not.toHaveBeenCalled();
  });
});
