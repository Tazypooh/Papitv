import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getBuiltinSourcesMock, NotFoundErrorMock, remoteProviderApisMock, makeProviderUrlMock, connectServerSideEventsMock } = vi.hoisted(() => ({
  getBuiltinSourcesMock: vi.fn(),
  remoteProviderApisMock: vi.fn(
    (): Array<{
      url: string;
      metadata: Array<{ id: string; name: string; rank: number; type: "source" | "embed"; mediaTypes?: string[] }>;
    }> => [],
  ),
  makeProviderUrlMock: vi.fn(),
  connectServerSideEventsMock: vi.fn(),
  NotFoundErrorMock: class extends Error {
    constructor(message: string) {
      super(message);
      this.name = "NotFoundError";
    }
  },
}));
vi.mock("@movie-web/providers", () => ({
  getBuiltinSources: getBuiltinSourcesMock,
  NotFoundError: NotFoundErrorMock,
  flags: { CORS_ALLOWED: "cors-allowed", IP_LOCKED: "ip-locked", CF_BLOCKED: "cf-blocked", PROXY_BLOCKED: "proxy-blocked" },
}));
vi.mock("@/backend/helpers/providerApi", () => ({
  getRemoteProviderApis: remoteProviderApisMock,
  makeProviderUrl: makeProviderUrlMock,
  connectServerSideEvents: connectServerSideEventsMock,
}));

import type { ProviderControls, Stream } from "@movie-web/providers";

import { isStrongerCandidate, PlayableRunOutput, runBest } from "@/backend/providers/runBest";
import { recordSourceHealth, resetSourceHealthForTests } from "@/backend/providers/sourceHealth";

function fileStream(quality: string, audioLanguage?: string): Stream {
  return {
    type: "file",
    qualities: {
      [quality]: { type: "mp4", url: `https://media.example/${quality}.mp4` },
    },
    audioLanguage,
  } as unknown as Stream;
}

function unknownStream(): Stream {
  return fileStream("720");
}

function englishTrackStream(quality: string): Stream {
  return {
    type: "file",
    qualities: { [quality]: { type: "mp4", url: `https://media.example/${quality}.mp4` } },
    audioTracks: [{ language: "en", trackId: 1 }],
    captions: [],
  } as unknown as Stream;
}

function source(id: string, rank: number, mediaTypes: string[] = ["movie"]) {
  return { id, rank, mediaTypes };
}

function createEvents() {
  return {
    init: vi.fn(),
    start: vi.fn(),
    update: vi.fn(),
    discoverEmbeds: vi.fn(),
  };
}

async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("condition was not met");
}

function createProviders(
  sourceIds: string[],
  embedIds: string[],
  runSourceScraper: (...args: any[]) => Promise<any>,
  runEmbedScraper: (...args: any[]) => Promise<any> = async () => ({}),
) {
  return {
    listSources: vi.fn(() =>
      sourceIds.map((id) => ({
        id,
        type: "source",
        mediaTypes: getBuiltinSourcesMock().find((source: { id: string }) => source.id === id)?.mediaTypes,
      })),
    ),
    listEmbeds: vi.fn(() => embedIds.map((id) => ({ id, type: "embed" }))),
    runSourceScraper,
    runEmbedScraper,
  } as unknown as ProviderControls;
}

describe("runBest", () => {
  beforeEach(() => {
    getBuiltinSourcesMock.mockReset();
    remoteProviderApisMock.mockReturnValue([]);
    makeProviderUrlMock.mockReset();
    connectServerSideEventsMock.mockReset();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(512), { status: 206 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("skips a missing first fragment, rejects empty responses and passes lower-ranked backups to the player", async () => {
    const ids = ["missing", "empty", "first", "backup"];
    getBuiltinSourcesMock.mockReturnValue(ids.map((id, i) => source(id, 10 - i)));
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input.endsWith("m3u8")) return new Response("#EXTM3U\n#EXTINF:10,\npart.ts");
      if (input.includes("missing")) return new Response("Not found", { status: 404 });
      return new Response(new Uint8Array(512), { status: 206 });
    }));
    const providers = createProviders(ids, [], async ({ id }) => ({
      stream: id === "empty" ? [] : [{ type: "hls", playlist: `https://media.example/${id}/index.m3u8`, audioLanguage: "en" }],
      embeds: [],
    }));
    const events = { ...createEvents(), playable: vi.fn() };
    const result = await runBest(providers, { type: "movie", title: "Welcome Home Roscoe Jenkins", tmdbId: "13490", releaseYear: 2008, originalLanguage: "en" }, events);
    expect(result?.sourceId).toBe("first");
    expect(events.playable.mock.calls.map(([candidate]) => candidate.sourceId)).toEqual(["first", "backup"]);
    expect(events.update).toHaveBeenCalledWith(expect.objectContaining({ id: "missing", status: "failure" }));
    expect(events.update).toHaveBeenCalledWith(expect.objectContaining({ id: "empty", status: "notfound" }));
  });

  it("falls through foreign and unknown streams to a verified English browser source", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("foreign", 3), source("unknown", 2), source("english", 1)]);
    const streams: Record<string, Stream> = {
      foreign: fileStream("4k", "ja"),
      unknown: unknownStream(),
      english: fileStream("720", "en"),
    };
    const runSourceScraper = vi.fn(async ({ id }: { id: string }) => ({ stream: [streams[id]], embeds: [] }));
    const providers = createProviders(["foreign", "unknown", "english"], [], runSourceScraper);

    const result = await runBest(providers, { type: "movie" } as any, createEvents());

    expect(result?.sourceId).toBe("english");
    expect(result?.audioProof.language).toBe("en");
    expect(runSourceScraper).toHaveBeenCalledTimes(3);
  });

  it("rejects streams when their audio language cannot be verified as English", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("unknown", 1)]);
    const providers = createProviders(["unknown"], [], vi.fn(async () => ({ stream: [unknownStream()], embeds: [] })));

    const result = await runBest(providers, { type: "movie" } as any, createEvents());

    expect(result).toBeNull();
  });

  it("uses English original-language metadata for streams with no audio tags", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("untagged", 1)]);
    const providers = createProviders(["untagged"], [], vi.fn(async () => ({ stream: [unknownStream()], embeds: [] })));

    const result = await runBest(providers, { type: "movie", originalLanguage: "en" } as any, createEvents());

    expect(result?.sourceId).toBe("untagged");
    expect(result?.audioProof.language).toBe("en");
  });

  it("continues to reject streams explicitly marked as non-English", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("foreign", 1)]);
    const providers = createProviders(["foreign"], [], vi.fn(async () => ({ stream: [fileStream("4k", "ja")], embeds: [] })));

    const result = await runBest(providers, { type: "movie", originalLanguage: "en" } as any, createEvents());

    expect(result).toBeNull();
  });

  it("uses only active sources that support the requested movie or episode media type", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("movie-only", 3), source("not-browser-compatible", 2), source("series-only", 1, ["show"])]);
    const runSourceScraper = vi.fn(async () => ({ stream: [], embeds: [] }));
    const providers = createProviders(["movie-only", "series-only"], [], runSourceScraper);
    const movieEvents = createEvents();

    await runBest(providers, { type: "movie" } as any, movieEvents);

    expect(movieEvents.init).toHaveBeenCalledWith({ sourceIds: ["movie-only"] });
    expect(runSourceScraper).toHaveBeenCalledTimes(1);
    expect(runSourceScraper).toHaveBeenCalledWith(expect.objectContaining({ id: "movie-only" }));

    runSourceScraper.mockClear();
    const episodeEvents = createEvents();
    await runBest(providers, { type: "show" } as any, episodeEvents);

    expect(episodeEvents.init).toHaveBeenCalledWith({ sourceIds: ["series-only"] });
    expect(runSourceScraper).toHaveBeenCalledTimes(1);
    expect(runSourceScraper).toHaveBeenCalledWith(expect.objectContaining({ id: "series-only" }));
  });

  it("uses the higher-ranked source ahead of a lower-ranked one with more quality", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("english-low", 2), source("english-high", 1)]);
    const streams: Record<string, Stream> = {
      "english-low": fileStream("720", "en"),
      "english-high": fileStream("4k", "en"),
    };
    const runSourceScraper = vi.fn(async ({ id }: { id: string }) => ({ stream: [streams[id]], embeds: [] }));
    const providers = createProviders(["english-low", "english-high"], [], runSourceScraper);

    const result = await runBest(providers, { type: "movie" } as any, createEvents());

    expect(result?.sourceId).toBe("english-low");
  });

  it("continues through unverified streams and ignores embeds outside the browser provider list", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("source", 1)]);
    const runSourceScraper = vi.fn(async () => ({
      stream: [fileStream("4k", "fr")],
      embeds: [
        { embedId: "browser-embed", url: "https://embed.example/video" },
        { embedId: "unsupported-embed", url: "https://unsupported.example/video" },
      ],
    }));
    const runEmbedScraper = vi.fn(async () => ({ stream: [fileStream("1080", "en")] }));
    const providers = createProviders(["source"], ["browser-embed"], runSourceScraper, runEmbedScraper);
    const events = createEvents();

    const result = await runBest(providers, { type: "movie" } as any, events);

    expect(result?.sourceId).toBe("source");
    expect(result?.embedId).toBe("browser-embed");
    expect(runEmbedScraper).toHaveBeenCalledTimes(1);
    expect(events.discoverEmbeds).toHaveBeenCalledWith({
      sourceId: "source",
      embeds: [{ id: "source-0", embedScraperId: "browser-embed" }],
    });
  });

  it("starts every source scraper at once instead of working through a queue", async () => {
    const sources = Array.from({ length: 12 }, (_, index) => source(`source-${index + 1}`, 12 - index));
    getBuiltinSourcesMock.mockReturnValue(sources);
    const started: string[] = [];
    const deferred: Record<string, () => void> = {};
    const runSourceScraper = vi.fn(
      ({ id }: { id: string }) =>
        new Promise<any>((resolve) => {
          started.push(id);
          deferred[id] = () => resolve({ stream: [], embeds: [] });
        }),
    );
    const providers = createProviders(sources.map((item) => item.id), [], runSourceScraper);

    const scrapePromise = runBest(providers, { type: "movie" } as any, createEvents());

    await until(() => started.length === sources.length);
    expect(started).toHaveLength(sources.length);
    for (const id of started) deferred[id]();
    await scrapePromise;
    expect(runSourceScraper).toHaveBeenCalledTimes(sources.length);
  });

  it("announces a fast low-ranked source while higher-ranked hang, then swaps when the better one arrives", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("slow", 2), source("fast", 1)]);
    const deferred: Record<string, (value: any) => void> = {};
    const runSourceScraper = vi.fn(
      ({ id }: { id: string }) =>
        new Promise((resolve) => {
          deferred[id] = resolve;
        }),
    );
    const providers = createProviders(["slow", "fast"], [], runSourceScraper);
    const events = { ...createEvents(), best: vi.fn() };

    const scrapePromise = runBest(providers, { type: "movie" } as any, events, [], { sourceTimeoutMs: 1000 });
    await until(() => Object.keys(deferred).length === 2);

    deferred.fast({ stream: [fileStream("720", "en")], embeds: [] });
    await until(() => events.best.mock.calls.length === 1);
    expect(events.best.mock.calls[0][0].sourceId).toBe("fast");

    deferred.slow({ stream: [fileStream("480", "en")], embeds: [] });
    const result = await scrapePromise;
    expect(events.best.mock.calls[1][0].sourceId).toBe("slow");
    expect(result?.sourceId).toBe("slow");
  });

  it("tries sources with a history of working before recently failing ones", async () => {
    resetSourceHealthForTests();
    for (let i = 0; i < 8; i += 1) recordSourceHealth("health-good", "success");
    for (let i = 0; i < 8; i += 1) recordSourceHealth("health-bad", "failure");
    getBuiltinSourcesMock.mockReturnValue([source("health-bad", 5), source("health-good", 5)]);
    const events = createEvents();
    const providers = createProviders(["health-bad", "health-good"], [], vi.fn(async () => ({ stream: [], embeds: [] })));
    await runBest(providers, { type: "movie" } as any, events);
    expect(events.init).toHaveBeenCalledWith({ sourceIds: ["health-good", "health-bad"] });
    resetSourceHealthForTests();
  });

  it("starts a reliable source ahead of a poorly performing one with better quality", async () => {
    resetSourceHealthForTests();
    for (let i = 0; i < 8; i += 1) recordSourceHealth("health-bad", "failure");
    getBuiltinSourcesMock.mockReturnValue([source("health-bad", 10), source("health-fresh", 1)]);
    const streams: Record<string, Stream> = {
      "health-bad": fileStream("4k", "en"),
      "health-fresh": fileStream("720", "en"),
    };
    const providers = createProviders(["health-bad", "health-fresh"], [], vi.fn(async ({ id }: { id: string }) => ({ stream: [streams[id]], embeds: [] })));

    const result = await runBest(providers, { type: "movie" } as any, createEvents());

    expect(result?.sourceId).toBe("health-fresh");
    resetSourceHealthForTests();
  });

  it("tries sources that have never returned a working stream after the working ones so they can still recover", async () => {
    resetSourceHealthForTests();
    for (let i = 0; i < 12; i += 1) recordSourceHealth("never-worked", "failure");
    getBuiltinSourcesMock.mockReturnValue([source("never-worked", 10), source("alive", 1)]);
    const runSourceScraper = vi.fn(async (_args: { id: string }) => ({ stream: [], embeds: [] }));
    const providers = createProviders(["never-worked", "alive"], [], runSourceScraper);
    const events = createEvents();

    await runBest(providers, { type: "movie" } as any, events);

    expect(events.init).toHaveBeenCalledWith({ sourceIds: ["alive", "never-worked"] });
    expect(runSourceScraper).toHaveBeenCalledTimes(2);
    expect(runSourceScraper.mock.calls.map(([args]) => args.id)).toEqual(["alive", "never-worked"]);
    resetSourceHealthForTests();
  });

  it("starts the proven LookMovie and VidSpeed sources before higher ranked providers", async () => {
    getBuiltinSourcesMock.mockReturnValue([
      source("slow", 100, ["movie", "show"]),
      source("8stream", 5, ["movie", "show"]),
      source("soapertv", 4, ["movie", "show"]),
    ]);
    const events = createEvents();
    const providers = createProviders(
      ["slow", "8stream", "soapertv"],
      [],
      vi.fn(async () => ({ stream: [], embeds: [] })),
    );

    await runBest(providers, { type: "show" } as any, events);

    expect(events.init).toHaveBeenCalledWith({ sourceIds: ["8stream", "soapertv", "slow"] });
  });

  it("ignores progress callbacks that fire after source and embed scrapers complete", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("source", 1)]);
    const runSourceScraper = vi.fn(async ({ events }: { events: { update: (event: any) => void } }) => {
      setTimeout(() => events.update({ id: "source", percentage: 50, status: "pending" }), 0);
      return { stream: [], embeds: [{ embedId: "embed", url: "https://embed.example/video" }] };
    });
    const runEmbedScraper = vi.fn(async ({ events }: { events: { update: (event: any) => void } }) => {
      setTimeout(() => events.update({ id: "embed", percentage: 50, status: "pending" }), 0);
      return { stream: [fileStream("720", "en")] };
    });
    const providers = createProviders(["source"], ["embed"], runSourceScraper, runEmbedScraper);
    const events = createEvents();

    await runBest(providers, { type: "movie" } as any, events);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events.update.mock.calls.map(([event]) => event)).toEqual([
      { id: "source-0", percentage: 100, status: "success", reason: undefined },
      { id: "source", percentage: 100, status: "success", reason: undefined },
    ]);
  });

  it("marks expected source misses as not found instead of scraper failures", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("missing", 1)]);
    const events = createEvents();
    const providers = createProviders(
      ["missing"],
      [],
      vi.fn(async () => {
        throw new NotFoundErrorMock("No streams found");
      }),
    );

    const result = await runBest(providers, { type: "movie" } as any, events);

    expect(result).toBeNull();
    expect(events.update).toHaveBeenCalledWith({
      id: "missing",
      percentage: 100,
      status: "notfound",
      reason: "No streams found",
    });
  });

  it("marks expected embed misses as not found instead of scraper failures", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("source", 1)]);
    const events = createEvents();
    const providers = createProviders(
      ["source"],
      ["embed"],
      vi.fn(async () => ({ embeds: [{ embedId: "embed", url: "https://embed.example/video" }] })),
      vi.fn(async () => {
        throw new NotFoundErrorMock("No stream list returned");
      }),
    );

    const result = await runBest(providers, { type: "movie" } as any, events);

    expect(result).toBeNull();
    expect(events.update).toHaveBeenCalledWith({
      id: "source-0",
      percentage: 100,
      status: "notfound",
      reason: "No stream list returned",
    });
    expect(events.update).toHaveBeenCalledWith({
      id: "source",
      percentage: 100,
      status: "notfound",
      reason: undefined,
    });
  });

  it("loads streams with verified English audio ahead of original-language fallback streams", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("fallback", 2), source("english", 1)]);
    const streams: Record<string, Stream> = {
      fallback: unknownStream(),
      english: englishTrackStream("720"),
    };
    const runSourceScraper = vi.fn(async ({ id }: { id: string }) => ({ stream: [streams[id]], embeds: [] }));
    const providers = createProviders(["fallback", "english"], [], runSourceScraper);

    const result = await runBest(providers, { type: "movie", originalLanguage: "en" } as any, createEvents());

    expect(result?.sourceId).toBe("english");
    expect(result?.audioProof.tracks.length).toBeGreaterThan(0);
  });

  it("keeps the first played source when a later source only adds an English audio track", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("look", 2), source("track", 1)]);
    const deferred: Record<string, (value: any) => void> = {};
    const runSourceScraper = vi.fn(
      ({ id }: { id: string }) =>
        new Promise((resolve) => {
          deferred[id] = resolve;
        }),
    );
    const providers = createProviders(["look", "track"], [], runSourceScraper);
    const events = { ...createEvents(), best: vi.fn() };

    const scrapePromise = runBest(providers, { type: "movie" } as any, events);
    await until(() => Object.keys(deferred).length === 2);

    const lookStream = {
      ...fileStream("720", "en"),
      captions: [{ id: "en", type: "vtt", url: "https://media.example/en.vtt", language: "en", hasCorsRestrictions: false }],
    } as Stream;
    deferred.look({ stream: [lookStream], embeds: [] });
    await until(() => events.best.mock.calls.length === 1);
    deferred.track({ stream: [englishTrackStream("720")], embeds: [] });
    const result = await scrapePromise;

    expect(result?.sourceId).toBe("look");
    expect(events.best).toHaveBeenCalledTimes(1);
  });

  it("swaps to the first played source when it arrives with English subtitles", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("look", 2), source("track", 1)]);
    const deferred: Record<string, (value: any) => void> = {};
    const runSourceScraper = vi.fn(
      ({ id }: { id: string }) =>
        new Promise((resolve) => {
          deferred[id] = resolve;
        }),
    );
    const providers = createProviders(["look", "track"], [], runSourceScraper);
    const events = { ...createEvents(), best: vi.fn() };

    const scrapePromise = runBest(providers, { type: "movie" } as any, events);
    await until(() => Object.keys(deferred).length === 2);

    deferred.track({ stream: [englishTrackStream("720")], embeds: [] });
    await until(() => events.best.mock.calls.length === 1);
    const lookStream = {
      ...fileStream("720", "en"),
      captions: [{ id: "en", type: "vtt", url: "https://media.example/en.vtt", language: "en", hasCorsRestrictions: false }],
    } as Stream;
    deferred.look({ stream: [lookStream], embeds: [] });
    const result = await scrapePromise;

    expect(result?.sourceId).toBe("look");
    expect(events.best).toHaveBeenCalledTimes(2);
  });

  it("announces the first verified stream right away and each strictly better one after", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("mid", 2), source("high", 3), source("low", 1)]);
    const deferred: Record<string, (value: any) => void> = {};
    const runSourceScraper = vi.fn(
      ({ id }: { id: string }) =>
        new Promise((resolve) => {
          deferred[id] = resolve;
        }),
    );
    const providers = createProviders(["mid", "high", "low"], [], runSourceScraper);
    const events = { ...createEvents(), best: vi.fn() };

    const scrapePromise = runBest(providers, { type: "movie" } as any, events);
    await until(() => Object.keys(deferred).length === 3);

    deferred.mid({ stream: [fileStream("720", "en")], embeds: [] });
    await until(() => events.best.mock.calls.length === 1);
    expect(events.best.mock.calls[0][0].sourceId).toBe("mid");

    deferred.low({ stream: [fileStream("480", "en")], embeds: [] });
    deferred.high({ stream: [fileStream("4k", "en")], embeds: [] });
    const result = await scrapePromise;

    expect(events.best).toHaveBeenCalledTimes(2);
    expect(events.best.mock.calls[1][0].sourceId).toBe("high");
    expect(result?.sourceId).toBe("high");
  });

  it("writes off a stalled source so the rest of the scrape still finishes", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("stalled", 2), source("working", 1)]);
    const runSourceScraper = vi.fn(({ id }: { id: string }) => {
      if (id === "stalled") return new Promise(() => undefined);
      return Promise.resolve({ stream: [fileStream("720", "en")], embeds: [] });
    });
    const providers = createProviders(["stalled", "working"], [], runSourceScraper);
    const events = createEvents();

    const result = await runBest(providers, { type: "movie" } as any, events, [], { sourceTimeoutMs: 20 });

    expect(result?.sourceId).toBe("working");
    expect(events.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "stalled", percentage: 100, status: "failure" }),
    );
  });

  it("stops sweeping sources when the scrape is cancelled", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("one", 2), source("two", 1)]);
    const controller = new AbortController();
    const runSourceScraper = vi.fn(async () => {
      controller.abort();
      return { stream: [fileStream("720", "en")], embeds: [] };
    });
    const providers = createProviders(["one", "two"], [], runSourceScraper);
    const events = createEvents();

    const result = await runBest(providers, { type: "movie" } as any, events, [], { signal: controller.signal });

    expect(result).toBeNull();
    expect(runSourceScraper).toHaveBeenCalledTimes(1);
  });

  it("reports a verified source immediately and keeps loading backups after playback can start", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("first", 3), source("later", 2)]);
    const deferred: Record<string, (value: any) => void> = {};
    const runSourceScraper = vi.fn(
      ({ id }: { id: string }) =>
        new Promise<any>((resolve) => {
          deferred[id] = resolve;
          if (id === "first") resolve({ stream: [fileStream("1080", "en")], embeds: [] });
        }),
    );
    const providers = createProviders(["first", "later"], [], runSourceScraper);
    const events = { ...createEvents(), best: vi.fn(), playable: vi.fn() };

    const scrapePromise = runBest(providers, { type: "movie" } as any, events);
    await until(() => events.best.mock.calls.length === 1);

    expect(events.best.mock.calls[0][0].sourceId).toBe("first");
    expect(events.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "first", percentage: 100, status: "success" }),
    );
    await until(() => !!deferred.later);
    deferred.later({ stream: [fileStream("720", "en")], embeds: [] });
    const result = await scrapePromise;

    expect(events.playable.mock.calls.map(([candidate]) => candidate.sourceId)).toEqual(
      expect.arrayContaining(["first", "later"]),
    );
    expect(events.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "later", percentage: 100, status: "success" }),
    );
    expect(result?.sourceId).toBe("first");
  });

  it("swaps to a same-quality stream that carries subtitles", async () => {
    getBuiltinSourcesMock.mockReturnValue([source("plain", 2), source("subbed", 2)]);
    const deferred: Record<string, (value: any) => void> = {};
    const runSourceScraper = vi.fn(
      ({ id }: { id: string }) =>
        new Promise((resolve) => {
          deferred[id] = resolve;
        }),
    );
    const providers = createProviders(["plain", "subbed"], [], runSourceScraper);
    const events = { ...createEvents(), best: vi.fn() };

    const scrapePromise = runBest(providers, { type: "movie" } as any, events);
    await until(() => Object.keys(deferred).length === 2);

    deferred.plain({ stream: [fileStream("1080", "en")], embeds: [] });
    await until(() => events.best.mock.calls.length === 1);
    expect(events.best.mock.calls[0][0].sourceId).toBe("plain");

    const subbedStream = {
      ...fileStream("1080", "en"),
      captions: [{ id: "en", type: "vtt", url: "https://media.example/en.vtt", language: "en", hasCorsRestrictions: false }],
    } as Stream;
    deferred.subbed({ stream: [subbedStream], embeds: [] });
    const result = await scrapePromise;

    expect(events.best).toHaveBeenCalledTimes(2);
    expect(events.best.mock.calls[1][0].sourceId).toBe("subbed");
    expect(result?.sourceId).toBe("subbed");
  });

  it("keeps retrying a top source in the background and announces it when it recovers", async () => {
    resetSourceHealthForTests();
    getBuiltinSourcesMock.mockReturnValue([source("top", 10), source("backup", 1)]);
    let topAttempts = 0;
    const runSourceScraper = vi.fn(async ({ id }: { id: string }) => {
      if (id === "top") {
        topAttempts += 1;
        if (topAttempts <= 2) throw new Error("upstream busy");
        return { stream: [fileStream("1080", "en")], embeds: [] };
      }
      return { stream: [fileStream("720", "en")], embeds: [] };
    });
    const providers = createProviders(["top", "backup"], [], runSourceScraper);
    const events = { ...createEvents(), playable: vi.fn(), best: vi.fn() };

    const result = await runBest(providers, { type: "movie" } as any, events, [], {
      backgroundRetryTop: true,
      retryDelaysMs: [1, 1],
    });

    expect(result?.sourceId).toBe("backup");
    await until(() => events.playable.mock.calls.some(([candidate]) => candidate.sourceId === "top"));
    expect(events.best.mock.calls.some(([candidate]) => candidate.sourceId === "top")).toBe(true);
    expect(events.update).toHaveBeenCalledWith(expect.objectContaining({ id: "top", status: "success" }));
    expect(topAttempts).toBe(3);
    resetSourceHealthForTests();
  });

  it("retries a top source that came back not found and returns it when nothing else played", async () => {
    resetSourceHealthForTests();
    getBuiltinSourcesMock.mockReturnValue([source("top", 10)]);
    let attempts = 0;
    const runSourceScraper = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new NotFoundErrorMock("No streams found");
      return { stream: [fileStream("1080", "en")], embeds: [] };
    });
    const providers = createProviders(["top"], [], runSourceScraper);
    const events = { ...createEvents(), playable: vi.fn(), best: vi.fn() };

    const result = await runBest(providers, { type: "movie" } as any, events, [], {
      backgroundRetryTop: true,
      retryDelaysMs: [1, 1],
    });

    expect(result?.sourceId).toBe("top");
    expect(attempts).toBe(2);
    resetSourceHealthForTests();
  });

  it("does not retry background sources when the option is off", async () => {
    resetSourceHealthForTests();
    getBuiltinSourcesMock.mockReturnValue([source("top", 10), source("backup", 1)]);
    let topAttempts = 0;
    const runSourceScraper = vi.fn(async ({ id }: { id: string }) => {
      if (id === "top") {
        topAttempts += 1;
        throw new NotFoundErrorMock("No streams found");
      }
      return { stream: [fileStream("720", "en")], embeds: [] };
    });
    const providers = createProviders(["top", "backup"], [], runSourceScraper);
    const events = { ...createEvents(), playable: vi.fn(), best: vi.fn() };

    const result = await runBest(providers, { type: "movie" } as any, events);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(result?.sourceId).toBe("backup");
    expect(topAttempts).toBe(1);
    resetSourceHealthForTests();
  });

  it("does not recheck sources ranked below the one already playing", async () => {
    resetSourceHealthForTests();
    getBuiltinSourcesMock.mockReturnValue([source("top", 10), source("low", 1)]);
    let lowAttempts = 0;
    const runSourceScraper = vi.fn(async ({ id }: { id: string }) => {
      if (id === "low") {
        lowAttempts += 1;
        throw new NotFoundErrorMock("No streams found");
      }
      return { stream: [fileStream("1080", "en")], embeds: [] };
    });
    const providers = createProviders(["top", "low"], [], runSourceScraper);
    const events = { ...createEvents(), playable: vi.fn(), best: vi.fn() };

    const result = await runBest(providers, { type: "movie" } as any, events, [], {
      backgroundRetryTop: true,
      retryDelaysMs: [1, 1],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(result?.sourceId).toBe("top");
    expect(lowAttempts).toBe(1);
    resetSourceHealthForTests();
  });

  it("ranks a better source above a lower-ranked source with more quality", () => {
    const higher = {
      sourceId: "top",
      strength: { audioRank: 2, sourceRank: 900, quality: 40, captions: 0 },
    } as PlayableRunOutput;
    const lower = {
      sourceId: "backup",
      strength: { audioRank: 2, sourceRank: 800, quality: 60, captions: 2 },
    } as PlayableRunOutput;

    expect(isStrongerCandidate(higher, lower)).toBe(true);
    expect(isStrongerCandidate(lower, higher)).toBe(false);
  });
});



describe("remote provider catalogs", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("scrapes additional sources advertised by configured provider APIs", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(512), { status: 206 })));
    getBuiltinSourcesMock.mockReturnValue([]);
    remoteProviderApisMock.mockReturnValue([
      {
        url: "https://providers.example",
        metadata: [{ id: "remote-source", name: "Remote Source", rank: 1, type: "source", mediaTypes: ["movie"] }],
      },
    ]);
    makeProviderUrlMock.mockReturnValue({ scrapeSource: vi.fn(() => "https://providers.example/scrape/source") });
    connectServerSideEventsMock.mockResolvedValue({
      on: vi.fn(),
      promise: () => Promise.resolve({ stream: [fileStream("720", "en")], embeds: [] }),
    });
    const providers = createProviders([], [], vi.fn());
    const events = createEvents();

    const result = await runBest(providers, { type: "movie" } as any, events);

    expect(events.init).toHaveBeenCalledWith({ sourceIds: ["remote-source"] });
    expect(connectServerSideEventsMock).toHaveBeenCalledTimes(1);
    expect(result?.sourceId).toBe("remote-source");
    expect(result?.audioProof.language).toBe("en");
  });
});
