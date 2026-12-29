import { flags } from "@movie-web/providers";
import type { SourcererOutput, Stream } from "@movie-web/providers";

import { getProxyUrls } from "@/utils/proxyUrls";
import { mergeCachedMetadata } from "@/backend/helpers/providerApi";
import { checkStream, STREAM_UNAVAILABLE } from "@/backend/providers/checkStream";
import { makeProxyUrl } from "@/backend/providers/proxyUrl";

export type ScoutRecipe = {
  id: string;
  name: string;
  rank: number;
  kind: "html" | "api";
  mediaTypes?: Array<"movie" | "show">;
  movieUrl?: string;
  showUrl?: string;
  servers?: string[];
  headers?: Record<string, string>;
  jsonUrlPath?: string;
  streamReferer?: string;
  streamOrigin?: string;
  streamCookie?: string;
};

type ScoutMedia = {
  type: "movie" | "show";
  tmdbId: string;
  title: string;
  releaseYear: number;
  imdbId: string;
  originalLanguage: string;
  season?: number;
  episode?: number;
};

type ScoutFetch = (url: string, headers?: Record<string, string>) => Promise<unknown>;
type ScoutValidate = (stream: Stream, originalLanguage?: string) => Promise<unknown>;

const SCOUT_STORAGE_KEY = "papitv-source-scout-v1";
// Every reload checks the catalog, but only re-probes after this long so a
// phone refresh does not hammer every candidate site at once.
const SCOUT_TTL_MS = 30 * 60 * 1000;
const MAX_PAGES = 6;

const discoverySamples: Record<"movie" | "show", ScoutMedia> = {
  movie: {
    type: "movie",
    tmdbId: "603",
    title: "The Matrix",
    releaseYear: 1999,
    imdbId: "tt0133093",
    originalLanguage: "en",
  },
  show: {
    type: "show",
    tmdbId: "1396",
    title: "Breaking Bad",
    releaseYear: 2008,
    imdbId: "tt0903747",
    originalLanguage: "en",
    season: 1,
    episode: 1,
  },
};

// Recipes are checked automatically and only kept when they return playable
// video. The API recipe is the Vidzee endpoint; the HTML recipes cover other
// popular embeds, including any that are revived or start exposing HLS.
export const scoutRecipes: ScoutRecipe[] = [
  {
    id: "vidzee",
    name: "Vidzee",
    rank: 654,
    kind: "api",
    movieUrl: "https://core.vidzee.wtf/streams/movie/{tmdbId}?s={server}&e=0",
    showUrl: "https://core.vidzee.wtf/streams/tv/{tmdbId}/{season}/{episode}?s={server}&e=0",
    servers: ["dcloud", "tik"],
    headers: { Referer: "https://player.vidzee.wtf/", Origin: "https://player.vidzee.wtf" },
    jsonUrlPath: "url",
    streamReferer: "https://player.vidzee.wtf/",
    streamOrigin: "https://player.vidzee.wtf",
  },
  {
    id: "scout-2embed",
    name: "2Embed",
    rank: 634,
    kind: "html",
    movieUrl: "https://www.2embed.cc/embed/{tmdbId}",
    showUrl: "https://www.2embed.cc/embedtv/{tmdbId}&s={season}&e={episode}",
  },
  {
    id: "scout-vidsrcme",
    name: "VidSrc",
    rank: 633,
    kind: "html",
    movieUrl: "https://vidsrc.me/embed/movie?tmdb={tmdbId}",
    showUrl: "https://vidsrc.me/embed/tv?tmdb={tmdbId}&season={season}&episode={episode}",
  },
  {
    id: "scout-vidsrcto",
    name: "VidSrc.to",
    rank: 632,
    kind: "html",
    movieUrl: "https://vidsrc.to/embed/movie/{tmdbId}",
    showUrl: "https://vidsrc.to/embed/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-vidsrcsu",
    name: "VidSrc.su",
    rank: 631,
    kind: "html",
    movieUrl: "https://vidsrc.su/embed/movie/{tmdbId}",
    showUrl: "https://vidsrc.su/embed/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-vidnest",
    name: "VidNest",
    rank: 630,
    kind: "html",
    movieUrl: "https://vidnest.fun/movie/{tmdbId}",
    showUrl: "https://vidnest.fun/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-autoembed",
    name: "AutoEmbed",
    rank: 629,
    kind: "html",
    movieUrl: "https://autoembed.cc/embed/movie/{tmdbId}",
    showUrl: "https://autoembed.cc/embed/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-embedsu",
    name: "Embed.su",
    rank: 628,
    kind: "html",
    movieUrl: "https://embed.su/embed/movie/{tmdbId}",
    showUrl: "https://embed.su/embed/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-moviesapi",
    name: "MoviesAPI",
    rank: 627,
    kind: "html",
    movieUrl: "https://moviesapi.club/movie/{tmdbId}",
    showUrl: "https://moviesapi.club/tv/{tmdbId}-{season}-{episode}",
  },
  {
    id: "scout-111movies",
    name: "111Movies",
    rank: 626,
    kind: "html",
    movieUrl: "https://111movies.com/movie/{tmdbId}",
    showUrl: "https://111movies.com/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-multiembed",
    name: "MultiEmbed",
    rank: 625,
    kind: "html",
    movieUrl: "https://multiembed.mov/?video_id={tmdbId}&tmdb=1",
    showUrl: "https://multiembed.mov/?video_id={tmdbId}&tmdb=1&s={season}&e={episode}",
  },
  {
    id: "scout-vidsrcnet",
    name: "VidSrc.net",
    rank: 624,
    kind: "html",
    movieUrl: "https://vidsrc.net/embed/movie/{tmdbId}",
    showUrl: "https://vidsrc.net/embed/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-vidsrcxyz",
    name: "VidSrc.xyz",
    rank: 623,
    kind: "html",
    movieUrl: "https://vidsrc.xyz/embed/movie/{tmdbId}",
    showUrl: "https://vidsrc.xyz/embed/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-vidsrccc",
    name: "VidSrc.cc",
    rank: 622,
    kind: "html",
    movieUrl: "https://vidsrc.cc/v2/embed/movie/{tmdbId}",
    showUrl: "https://vidsrc.cc/v2/embed/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-vidsrcin",
    name: "VidSrc.in",
    rank: 621,
    kind: "html",
    movieUrl: "https://vidsrc.in/embed/movie/{tmdbId}",
    showUrl: "https://vidsrc.in/embed/tv?tmdb={tmdbId}&season={season}&episode={episode}",
  },
  {
    id: "scout-vidsrcpm",
    name: "VidSrc.pm",
    rank: 620,
    kind: "html",
    movieUrl: "https://vidsrc.pm/embed/movie/{tmdbId}",
    showUrl: "https://vidsrc.pm/embed/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-vidsrcvip",
    name: "VidSrc.vip",
    rank: 619,
    kind: "html",
    movieUrl: "https://vidsrc.vip/embed/movie/{tmdbId}",
    showUrl: "https://vidsrc.vip/embed/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-vidsrcpro",
    name: "VidSrc.pro",
    rank: 618,
    kind: "html",
    movieUrl: "https://vidsrc.pro/embed/movie/{tmdbId}",
    showUrl: "https://vidsrc.pro/embed/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-2embedskin",
    name: "2Embed.skin",
    rank: 617,
    kind: "html",
    movieUrl: "https://2embed.skin/embed/movie/{tmdbId}",
    showUrl: "https://2embed.skin/embedtv/{tmdbId}&s={season}&e={episode}",
  },
  {
    id: "scout-vidlink",
    name: "VidLink",
    rank: 616,
    kind: "html",
    movieUrl: "https://vidlink.pro/movie/{tmdbId}",
    showUrl: "https://vidlink.pro/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-vidfast",
    name: "VidFast",
    rank: 615,
    kind: "html",
    movieUrl: "https://vidfast.pro/movie/{tmdbId}",
    showUrl: "https://vidfast.pro/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-videasy",
    name: "VidEasy",
    rank: 614,
    kind: "html",
    movieUrl: "https://player.videasy.net/movie/{tmdbId}",
    showUrl: "https://player.videasy.net/tv/{tmdbId}/{season}/{episode}",
  },
  {
    id: "scout-vixsrc",
    name: "VixSrc",
    rank: 613,
    kind: "html",
    movieUrl: "https://vixsrc.to/movie/{tmdbId}",
    showUrl: "https://vixsrc.to/tv/{tmdbId}/{season}/{episode}",
  },
];

export function extractEmbedTargets(html: string, pageUrl: string): { media: string[]; frames: string[] } {
  const normalized = html
    .replace(/&amp;/gi, "&")
    .replace(/\\\//g, "/")
    .replace(/\\u002F/gi, "/")
    .replace(/\\u0026/gi, "&");
  const media = [
    ...new Set(
      (normalized.match(/https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/gi) ?? []).filter(
        (url) => !/\.(?:png|jpe?g|webp|gif)(?:\?|$)/i.test(url),
      ),
    ),
  ];
  const frames: string[] = [];
  for (const match of normalized.matchAll(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const resolved = new URL(match[1], pageUrl);
      if (!/^https?:$/.test(resolved.protocol)) continue;
      if (/(?:google|googlesyndication|doubleclick|facebook|histats|cloudflareinsights|font)/i.test(resolved.hostname)) continue;
      const href = resolved.href;
      if (!frames.includes(href)) frames.push(href);
    } catch {
      // Ignore malformed iframe URLs.
    }
  }
  return { media, frames };
}

function fillTemplate(template: string, media: ScoutMedia, server?: string): string {
  return template
    .replace(/\{tmdbId\}/g, encodeURIComponent(media.tmdbId))
    .replace(/\{season\}/g, encodeURIComponent(String(media.season ?? 1)))
    .replace(/\{episode\}/g, encodeURIComponent(String(media.episode ?? 1)))
    .replace(/\{server\}/g, encodeURIComponent(server ?? ""));
}

function templateFor(recipe: ScoutRecipe, media: ScoutMedia): string | null {
  const template = media.type === "show" ? recipe.showUrl : recipe.movieUrl;
  return template && (recipe.mediaTypes ?? mediaTypesFor(recipe)).includes(media.type) ? template : null;
}

function mediaTypesFor(recipe: ScoutRecipe): Array<"movie" | "show"> {
  if (recipe.mediaTypes?.length) return recipe.mediaTypes;
  const types: Array<"movie" | "show"> = [];
  if (recipe.movieUrl) types.push("movie");
  if (recipe.showUrl) types.push("show");
  return types;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function readPath(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((current, key) => {
    if (current && typeof current === "object") return (current as Record<string, unknown>)[key];
    return undefined;
  }, value);
}

function streamFromUrl(url: string, referer: string, recipe: ScoutRecipe): Stream | null {
  const extra: Record<string, string> = { referer, rewrite: "m3u8" };
  if (recipe.streamOrigin) extra.origin = recipe.streamOrigin;
  if (recipe.streamCookie) extra.cookie = recipe.streamCookie;
  if (/\.m3u8(?:\?|$)/i.test(url)) {
    return {
      id: "primary",
      type: "hls",
      playlist: makeProxyUrl(url, extra),
      flags: [flags.CORS_ALLOWED],
      captions: [],
    } as Stream;
  }
  if (/\.mp4(?:\?|$)/i.test(url)) {
    const fileExtra: Record<string, string> = { referer };
    if (recipe.streamOrigin) fileExtra.origin = recipe.streamOrigin;
    if (recipe.streamCookie) fileExtra.cookie = recipe.streamCookie;
    return {
      id: "primary",
      type: "file",
      qualities: { unknown: { type: "mp4", url: makeProxyUrl(url, fileExtra) } },
      flags: [flags.CORS_ALLOWED],
      captions: [],
    } as unknown as Stream;
  }
  return null;
}

async function scanHtmlPages(startUrl: string, fetchPage: (url: string) => Promise<string>) {
  const found = new Map<string, string>();
  const visited = new Set<string>();
  const queue: Array<{ url: string; depth: number }> = [{ url: startUrl, depth: 0 }];
  let pages = 0;
  while (queue.length > 0 && pages < MAX_PAGES) {
    const item = queue.shift()!;
    if (visited.has(item.url)) continue;
    visited.add(item.url);
    pages += 1;
    let html = "";
    try {
      html = await fetchPage(item.url);
    } catch {
      continue;
    }
    if (!html) continue;
    const { media, frames } = extractEmbedTargets(html, item.url);
    media.forEach((url) => {
      if (!found.has(url)) found.set(url, item.url);
    });
    if (item.depth < 2) {
      frames.slice(0, 2).forEach((frame) => {
        if (!visited.has(frame)) queue.push({ url: frame, depth: item.depth + 1 });
      });
    }
  }
  return found;
}

type RecipeContext = {
  media: ScoutMedia;
  proxiedFetcher: (url: string, ops?: { headers?: Record<string, string> }) => Promise<unknown>;
};

async function scrapeRecipe(ctx: RecipeContext, recipe: ScoutRecipe, mediaType?: "movie" | "show"): Promise<SourcererOutput> {
  const media = mediaType ? { ...ctx.media, type: mediaType } : ctx.media;
  const template = templateFor(recipe, media);
  if (!template) throw new Error("Unsupported media type");

  if (recipe.kind === "api") {
    const servers = recipe.servers?.length ? recipe.servers : [""];
    const streams: Stream[] = [];
    for (const server of servers.slice(0, 4)) {
      try {
        const url = fillTemplate(template, media, server);
        const response = await ctx.proxiedFetcher(url, { headers: recipe.headers ?? {} });
        const value = readPath(parseJson(response), recipe.jsonUrlPath || "url");
        if (typeof value !== "string" || !/^https?:\/\//i.test(value)) continue;
        const stream = streamFromUrl(value, recipe.streamReferer || `${new URL(url).origin}/`, recipe);
        if (stream) streams.push({ ...stream, id: streams.length === 0 ? "primary" : `mirror-${streams.length}` });
      } catch {
        // A dead server must not hide the next one.
      }
    }
    if (streams.length === 0) throw new Error("No streams found");
    return { embeds: [], stream: streams };
  }

  const startUrl = fillTemplate(template, media);
  const found = await scanHtmlPages(startUrl, async (url) => {
    const response = await ctx.proxiedFetcher(url, { headers: { Referer: new URL(url).origin + "/" } });
    if (typeof response === "string") return response;
    if (response && typeof response === "object") return JSON.stringify(response);
    return "";
  });
  const streams: Stream[] = [];
  for (const [url, referer] of found) {
    const stream = streamFromUrl(url, referer, recipe);
    if (stream) streams.push({ ...stream, id: streams.length === 0 ? "primary" : `mirror-${streams.length}` });
  }
  if (streams.length === 0) throw new Error("No streams found");
  return { embeds: [], stream: streams };
}

function toScrapeMedia(media: ScoutMedia) {
  if (media.type === "show") {
    return {
      type: "show" as const,
      title: media.title,
      releaseYear: media.releaseYear,
      tmdbId: media.tmdbId,
      imdbId: media.imdbId,
      originalLanguage: media.originalLanguage,
      season: { number: media.season ?? 1, tmdbId: "1" },
      episode: { number: media.episode ?? 1, tmdbId: "1" },
    };
  }
  return {
    type: "movie" as const,
    title: media.title,
    releaseYear: media.releaseYear,
    tmdbId: media.tmdbId,
    imdbId: media.imdbId,
    originalLanguage: media.originalLanguage,
  };
}

async function defaultScoutFetch(url: string, headers?: Record<string, string>): Promise<unknown> {
  const proxyUrls = getProxyUrls();
  if (proxyUrls.length === 0) throw new Error("No proxy configured");
  let lastError: unknown;
  for (const proxyUrl of proxyUrls) {
    const proxy = new URL(proxyUrl);
    proxy.searchParams.set("destination", url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const response = await fetch(proxy.toString(), {
        headers: headers ?? {},
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (response.ok) {
        return await response.text();
      }
      lastError = new Error(`Proxy answered ${response.status}`);
      // A refusal or busy proxy may let the next one through; a normal 404 stops.
      if (response.status !== 403 && response.status !== 429 && response.status < 500) break;
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new Error("No proxy answered");
}

type ScoutOptions = {
  fetcher?: ScoutFetch;
  validate?: ScoutValidate;
  now?: number;
  recipes?: ScoutRecipe[];
  force?: boolean;
};

let loadedState = false;
let memoryScannedAt = 0;
let memoryWorking: ScoutRecipe[] = [];
let runningScout: Promise<{ scannedAt: number; working: string[]; total: number }> | null = null;

function loadStoredScout() {
  if (loadedState) return;
  loadedState = true;
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return;
  try {
    const raw = window.localStorage.getItem(SCOUT_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { scannedAt?: unknown; working?: unknown };
    if (typeof parsed.scannedAt !== "number" || !Array.isArray(parsed.working)) return;
    memoryScannedAt = parsed.scannedAt;
    memoryWorking = parsed.working.filter(
      (entry): entry is ScoutRecipe =>
        !!entry && typeof entry === "object" && typeof (entry as ScoutRecipe).id === "string" && typeof (entry as ScoutRecipe).name === "string",
    );
  } catch {
    memoryWorking = [];
    memoryScannedAt = 0;
  }
}

function saveScoutState() {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return;
  try {
    window.localStorage.setItem(SCOUT_STORAGE_KEY, JSON.stringify({ scannedAt: memoryScannedAt, working: memoryWorking }));
  } catch {
    // Storage unavailable; discovery still helps this session.
  }
}

export function getScoutedSources() {
  loadStoredScout();
  return memoryWorking.map((recipe) => ({
    id: recipe.id,
    name: recipe.name,
    rank: recipe.rank,
    type: "source" as const,
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes: mediaTypesFor(recipe),
    scrapeMovie: mediaTypesFor(recipe).includes("movie")
      ? async (ctx: { media: ScoutMedia; proxiedFetcher: RecipeContext["proxiedFetcher"] }) =>
          scrapeRecipe({ media: ctx.media, proxiedFetcher: ctx.proxiedFetcher }, recipe, "movie")
      : undefined,
    scrapeShow: mediaTypesFor(recipe).includes("show")
      ? async (ctx: { media: ScoutMedia; proxiedFetcher: RecipeContext["proxiedFetcher"] }) =>
          scrapeRecipe({ media: ctx.media, proxiedFetcher: ctx.proxiedFetcher }, recipe, "show")
      : undefined,
  }));
}

export async function probeRecipe(
  recipe: ScoutRecipe,
  media: ScoutMedia,
  fetcher: ScoutFetch,
  validate: ScoutValidate = checkStream,
): Promise<boolean> {
  try {
    const output = await scrapeRecipe(
      { media, proxiedFetcher: (url, ops) => fetcher(url, ops?.headers) },
      recipe,
      media.type,
    );
    for (const stream of output.stream ?? []) {
      const proof = await validate(stream, media.originalLanguage);
      if (proof && proof !== STREAM_UNAVAILABLE) return true;
    }
  } catch {
    // Candidate did not answer with a playable stream.
  }
  return false;
}

async function runWithLimit<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
}

export async function refreshSourceScout(options: ScoutOptions = {}) {
  loadStoredScout();
  const now = options.now ?? Date.now();
  if (!options.force && memoryScannedAt > 0 && now - memoryScannedAt < SCOUT_TTL_MS) {
    return { scannedAt: memoryScannedAt, working: memoryWorking.map((r) => r.id), total: scoutRecipes.length };
  }
  if (runningScout) return runningScout;

  runningScout = (async () => {
    const recipes = options.recipes ?? scoutRecipes;
    const fetcher = options.fetcher ?? defaultScoutFetch;
    const validate = options.validate ?? checkStream;
    const working: ScoutRecipe[] = [];
    const jobs: Array<{ recipe: ScoutRecipe; media: ScoutMedia }> = [];
    recipes.forEach((recipe) => {
      mediaTypesFor(recipe).forEach((mediaType) => jobs.push({ recipe, media: discoverySamples[mediaType] }));
    });
    await runWithLimit(jobs, 4, async (job) => {
      const ok = await probeRecipe(job.recipe, job.media, fetcher, validate);
      if (!ok) return;
      const existing = working.find((entry) => entry.id === job.recipe.id);
      if (existing) {
        existing.mediaTypes = [...new Set([...(existing.mediaTypes ?? []), job.media.type])];
      } else {
        working.push({ ...job.recipe, mediaTypes: [job.media.type] });
      }
    });

    // Never wipe sources that worked on an earlier scan just because this
    // particular refresh had no network; per-title validation still runs.
    const nextWorking = working.length > 0 ? working : memoryWorking;
    memoryWorking = nextWorking;
    memoryScannedAt = now;
    saveScoutState();

    const scoutedMetadata = getScoutedSources().map((source) => ({
      id: source.id,
      name: source.name,
      rank: source.rank,
      type: "source" as const,
      mediaTypes: source.mediaTypes,
    }));
    if (scoutedMetadata.length > 0) mergeCachedMetadata(scoutedMetadata as any);
    return { scannedAt: memoryScannedAt, working: memoryWorking.map((r) => r.id), total: recipes.length };
  })().finally(() => {
    runningScout = null;
  });

  return runningScout;
}

export const scoutInternals = {
  SCOUT_STORAGE_KEY,
  SCOUT_TTL_MS,
  discoverySamples,
  scrapeRecipe,
  scanHtmlPages,
  mediaTypesFor,
};
