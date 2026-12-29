import { flags, getBuiltinSources, NotFoundError } from "@movie-web/providers";
import type { SourcererOutput, Stream } from "@movie-web/providers";
import * as cheerio from "cheerio";

import { getMediaDetails } from "@/backend/metadata/tmdb";
import { TMDBContentTypes } from "@/backend/metadata/types/tmdb";
import { makeProxyUrl, runtimeOrigin } from "@/backend/providers/proxyUrl";
import { scoutInternals, scoutRecipes } from "@/backend/providers/sourceScout";
import { isEnglishSubtitleLanguage } from "@/backend/providers/subtitles";

type BuiltinSource = ReturnType<typeof getBuiltinSources>[number];
type MovieScrapeContext = Parameters<NonNullable<BuiltinSource["scrapeMovie"]>>[0];
type ShowScrapeContext = Parameters<NonNullable<BuiltinSource["scrapeShow"]>>[0];
type ScrapeContext = MovieScrapeContext | ShowScrapeContext;

type CommunitySource = {
  id: string;
  name: string;
  rank: number;
  type: "source";
  disabled: false;
  flags: Array<typeof flags.CORS_ALLOWED>;
  mediaTypes: Array<"movie" | "show">;
  scrapeMovie?: (ctx: MovieScrapeContext) => Promise<SourcererOutput>;
  scrapeShow?: (ctx: ShowScrapeContext) => Promise<SourcererOutput>;
};

function parseJson<T>(value: T | string): T {
  return typeof value === "string" ? (JSON.parse(value) as T) : value;
}

function qualityKey(quality: string | undefined): string {
  const value = (quality ?? "").toLowerCase();
  if (value.includes("2160") || value.includes("4k")) return "4k";
  if (value.includes("1080")) return "1080";
  if (value.includes("720")) return "720";
  if (value.includes("480")) return "480";
  if (value.includes("360")) return "360";
  return "unknown";
}

function base64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function headerPayload(headers: Record<string, string>): string {
  return base64Url(JSON.stringify(headers));
}

function normalHeaders(headers: unknown): Record<string, string> {
  const output: Record<string, string> = {};
  if (!headers || typeof headers !== "object") return output;
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (typeof value === "string" && value) output[key] = value;
  }
  return output;
}

function streamParams(headers: Record<string, string> | undefined): Record<string, string> {
  const params: Record<string, string> = {};
  if (!headers) return params;
  const extras: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!value) continue;
    const lowered = key.toLowerCase();
    if (lowered === "referer") params.referer = value;
    else if (lowered === "origin") params.origin = value;
    else if (lowered === "user-agent") params["user-agent"] = value;
    else if (lowered === "cookie") params.cookie = value;
    else if (lowered !== "content-type" && lowered !== "accept" && lowered !== "range") extras[lowered] = value;
  }
  if (Object.keys(extras).length > 0) params.headers = headerPayload(extras);
  return params;
}

function buildProxyFetch() {
  const origin = runtimeOrigin();
  return async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input && typeof input === "object" && "url" in input
          ? String((input as { url: unknown }).url)
          : String(input);
    const absolute = new URL(rawUrl, origin).toString();
    const proxy = new URL("/proxy", origin);
    proxy.searchParams.set("destination", absolute);
    const headers = new Headers(init.headers ?? undefined);
    const extras: Record<string, string> = {};
    for (const [key, value] of headers.entries()) {
      const lowered = key.toLowerCase();
      if (lowered === "referer") proxy.searchParams.set("referer", value);
      else if (lowered === "origin") proxy.searchParams.set("origin", value);
      else if (lowered === "user-agent") proxy.searchParams.set("user-agent", value);
      else if (lowered === "cookie") proxy.searchParams.set("cookie", value);
      else if (!["content-length", "connection", "accept-encoding"].includes(lowered)) extras[lowered] = value;
    }
    let body: BodyInit | undefined;
    const rawBody = init.body;
    if (rawBody !== undefined && rawBody !== null) {
      if (
        typeof rawBody === "string" ||
        rawBody instanceof URLSearchParams ||
        rawBody instanceof FormData ||
        rawBody instanceof Blob ||
        rawBody instanceof ArrayBuffer ||
        ArrayBuffer.isView(rawBody)
      ) {
        body = rawBody as BodyInit;
      } else {
        body = JSON.stringify(rawBody);
        extras["content-type"] = extras["content-type"] ?? "application/json";
      }
    }
    if (Object.keys(extras).length > 0) proxy.searchParams.set("headers", headerPayload(extras));
    return fetch(proxy.toString(), {
      method: init.method ?? "GET",
      body,
      signal: init.signal,
    });
  };
}

function makeCommunitySource(
  id: string,
  name: string,
  mediaTypes: Array<"movie" | "show">,
  scrape: (ctx: ScrapeContext) => Promise<SourcererOutput>,
): CommunitySource {
  return {
    id,
    name,
    rank: 0,
    type: "source",
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes,
    scrapeMovie: mediaTypes.includes("movie") ? (ctx) => scrape(ctx) : undefined,
    scrapeShow: mediaTypes.includes("show") ? (ctx) => scrape(ctx) : undefined,
  };
}

type GenreLike = { id?: number; name?: string };
const animeTitleCache = new Map<string, Promise<boolean>>();

/**
 * Anime-only providers handed a live-action title tend to answer with a
 * random anime stream, which plays the wrong show. Only let them serve
 * titles that are actually anime (Japanese/Chinese animation).
 */
function isAnimeMedia(media: { type: string; tmdbId: string; originalLanguage?: string }): Promise<boolean> {
  const language = media.originalLanguage?.trim().toLowerCase() ?? "";
  const key = `${media.type}:${media.tmdbId}:${language}`;
  const cached = animeTitleCache.get(key);
  if (cached) return cached;
  const check = (async () => {
    if (language && language !== "ja" && language !== "zh") return false;
    try {
      const type = media.type === "show" ? TMDBContentTypes.TV : TMDBContentTypes.MOVIE;
      const details = (await getMediaDetails(media.tmdbId, type)) as {
        genres?: GenreLike[];
        original_language?: string;
      };
      const genres = Array.isArray(details?.genres) ? details.genres : [];
      if (genres.length > 0) {
        const animation = genres.some((genre) => genre?.id === 16 || /animation|anime/i.test(genre?.name ?? ""));
        const detailsLanguage = (details?.original_language ?? language).trim().toLowerCase();
        return animation && (detailsLanguage === "ja" || detailsLanguage === "zh");
      }
    } catch {
      // TMDB unavailable: fall back to the original language we already have.
    }
    return language === "ja" || language === "zh";
  })();
  animeTitleCache.set(key, check);
  return check;
}

function isAnimeOnlyProvider(id: string): boolean {
  return /anime|hianime|anikage|anikoto|anizone|anizen|anidb|anineko|tokyoinsider/i.test(id);
}

function guardAnimeSource(scrape: (ctx: ScrapeContext) => Promise<SourcererOutput>) {
  return async (ctx: ScrapeContext) => {
    if (!(await isAnimeMedia(ctx.media))) throw new NotFoundError("Not an anime title");
    return scrape(ctx);
  };
}

// ---------------------------------------------------------------------------
// Community Nuvio scrapers (English-facing providers)
// ---------------------------------------------------------------------------

const tizenCatalogText = `
yoru|4khdhub|4KHDHub
yoru|animepahe|AnimePahe
yoru|uhdmovies|UHDMovies
yoru|moviesmod|MoviesMod
yoru|dahmermovies|DahmerMovies
yoru|netmirror|NetMirror
yoru|streamflix|StreamFlix
yoru|moviebox|MovieBox
yoru|vixsrc|Vixsrc
yoru|dvdplay|DVDPlay
yoru|yflix|YFlix
yoru|vidlink|Vidlink
yoru|vidnest|Vidnest
yoru|vidnest-anime|VidnestAnime
yoru|cinevibe|Cinevibe
yoru|cinemacity|CinemaCity
yoru|castle|Castle
yoru|showbox|ShowBox
yoru|hdhub4u|HDHub4u
yoru|allmovieland|AllMovieLand
yoru|dooflix|DooFlix
yoru|movieblast|MovieBlast
yoru|hianime|HiAnime
yoru|kurage|Kurage
yoru|anizone|AniZone
allinone|allanime|AllAnime
allinone|1shows|1Shows
allinone|allwish|All-Wish
allinone|animekai|AnimeKai
allinone|anikototv|AnikotoTV
allinone|anidb|AniDB
allinone|animesalt|AnimeSalt
allinone|animedekho|AnimeDekho
allinone|animetsu|Animetsu
allinone|animeworld|AnimeWorld
allinone|animezey|AnimeZeY
allinone|Cineby|Cineby
allinone|cinefreak|CineFreak
allinone|moonflix|MoonFlix
allinone|ctgmovies|CTGMovies
allinone|dahmermovies-tv|Dahmermovies-TV
allinone|fibwatch|FibWatch
allinone|goated|Goated
allinone|gramcinema|GramCinema
allinone|movieshunt|MoviesHunt
allinone|movies4u|Movies4u
allinone|nakios|Nakios
allinone|peachify|Peachify
allinone|playimdb|PlayIMDb
allinone|purstream|Purstream
allinone|topcartoons|TopCartoons
allinone|torrentio|Torrentio
allinone|vidrock|VidRock
allinone|vegamovies|VegaMovies
allinone|videasy|VidEasy
allinone|vidsrc|VidSrc
allinone|vidfast|VidFast
allinone|vidlove|VidLove
allinone|xpass|XPass
allinone|zinkmovies|ZinkMovies
allinone|mapple|Mapple
ray|nuvio-4khdhub|4KHDHub
ray|nuvio-airflix|Airflix
ray|nuvio-animepahe|AnimePahe
ray|nuvio-anineko|AniNeko
ray|nuvio-dahmermovies|DahmerMovies
ray|nuvio-embed69|Embed69
ray|nuvio-hdhub4u|HDHub4u
ray|nuvio-movieblast|MovieBlast
ray|nuvio-showbox|ShowBox
ray|nuvio-tokyoinsider|TokyoInsider
ray|nuvio-uhdmovies|UHDMovies
ray|nuvio-videasy|VidEasy
ray|nuvio-vidfast|VidFast
ray|nuvio-vidlink|VidLink
michat|myflixer-extractor|Myflixer
michat|watch32|Watch32
michat|xprime|Xprime
michat|adimoviebox|Adimoviebox
asura|biavox|BiaVox
asura|cinemm|CineMM
custom|twoembed|2Embed
custom|myembed|MyEmbed
`
  .trim()
  .split("\n")
  .map((line) => {
    const [repo, id, name] = line.split("|");
    return { repo, id, name };
  });

const cbProviders: Array<{ file: string; id: string; name: string }> = [
  { file: "4khdhub", id: "4khdhub", name: "4KHDHub" },
  { file: "anikage", id: "anikage", name: "AniKage" },
  { file: "anikoto", id: "anikoto", name: "Anikoto" },
  { file: "animesalt", id: "animesalt", name: "AnimeSalt" },
  { file: "animesky", id: "animesky", name: "AnimeSky" },
  { file: "animeworld", id: "animeworld", name: "AnimeWorld" },
  { file: "anizen", id: "anizen", name: "AniZen" },
  { file: "anizone", id: "anizone", name: "AniZone" },
  { file: "castle", id: "castle", name: "Castle" },
  { file: "dahmermovies-4k", id: "dahmermovies-tv", name: "DahmerMovies-TV" },
  { file: "dahmermovies", id: "dahmermovies", name: "DahmerMovies" },
  { file: "flixtrz", id: "flixtrz", name: "Flixtrz" },
  { file: "hdhub4u", id: "hdhub4u", name: "HDHub4u" },
  { file: "hdplay4u", id: "hdplay4u", name: "HDPlay4u" },
  { file: "kickassanime", id: "kickassanime", name: "KickAssAnime" },
  { file: "meowtv", id: "meowtv", name: "MeowTV" },
  { file: "moviebox", id: "moviebox", name: "MovieBox" },
  { file: "moviesdrive", id: "moviesdrive", name: "MoviesDrive" },
  { file: "play4u", id: "play4u", name: "Play4u" },
  { file: "reanime", id: "reanime", name: "Reanime" },
  { file: "toonstream", id: "toonstream", name: "ToonStream" },
  { file: "topcartoons", id: "topcartoons", name: "TopCartoons" },
  { file: "torrentio", id: "torrentio", name: "Torrentio" },
  { file: "vegamovies", id: "vegamovies", name: "VegaMovies" },
  { file: "vegaplay", id: "vegaplay", name: "VegaPlay" },
  { file: "vidrock", id: "vidrock", name: "VidRock" },
];

type TizenRawProvider = { repoId?: string; id?: string; name?: string; code?: string };
let tizenCodeCache: Promise<Map<string, string>> | null = null;

async function loadTizenCodeMap(ctx: ScrapeContext): Promise<Map<string, string>> {
  if (!tizenCodeCache) {
    tizenCodeCache = (async () => {
      const response = await ctx.fetcher<Record<string, TizenRawProvider> | string>(
        `${runtimeOrigin()}/tizen-providers.json`,
      );
      const parsed = parseJson<Record<string, TizenRawProvider>>(response);
      const map = new Map<string, string>();
      for (const provider of Object.values(parsed ?? {})) {
        if (!provider || typeof provider.code !== "string") continue;
        map.set(`${provider.repoId ?? ""}:${provider.id ?? ""}`, provider.code);
      }
      return map;
    })().catch((error) => {
      tizenCodeCache = null;
      throw error;
    });
  }
  return tizenCodeCache;
}

const cbCodeCache = new Map<string, Promise<string>>();

async function loadCbCode(ctx: ScrapeContext, file: string): Promise<string> {
  const cached = cbCodeCache.get(file);
  if (cached) return cached;
  const url = `https://raw.githubusercontent.com/SA7ANI/cb-providers/main/providers/${encodeURIComponent(file)}.js`;
  const request = (async () => {
    try {
      const response = await ctx.proxiedFetcher<string | unknown>(url, {
        headers: { "User-Agent": "Mozilla/5.0" },
      });
      return typeof response === "string" ? response : JSON.stringify(response);
    } catch {
      const response = await ctx.fetcher<string | unknown>(url);
      return typeof response === "string" ? response : JSON.stringify(response);
    }
  })();
  cbCodeCache.set(file, request);
  try {
    return await request;
  } catch (error) {
    cbCodeCache.delete(file);
    throw error;
  }
}

function tizenStreamsToOutput(streams: unknown): SourcererOutput {
  if (!Array.isArray(streams)) throw new NotFoundError("No streams found");
  const output: Stream[] = [];
  const seen = new Set<string>();
  for (const entry of streams) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as { url?: unknown; headers?: unknown; quality?: unknown; subtitles?: unknown };
    if (typeof candidate.url !== "string" || !/^https?:\/\//i.test(candidate.url)) continue;
    if (/\.mkv(?:\?|$)/i.test(candidate.url)) continue;
    const headers = normalHeaders(candidate.headers);
    const params = streamParams(headers);
    const isHls = /\.m3u8(?:\?|$)/i.test(candidate.url) || /mpegurl|hls/i.test(String(candidate.quality ?? ""));
    const captions: Stream["captions"] = [];
    if (Array.isArray(candidate.subtitles)) {
      for (const subtitle of candidate.subtitles) {
        if (!subtitle || typeof subtitle !== "object") continue;
        const sub = subtitle as { url?: unknown; language?: unknown; name?: unknown };
        if (typeof sub.url !== "string" || !/^https?:\/\//i.test(sub.url)) continue;
        if (
          !isEnglishSubtitleLanguage(String(sub.language ?? "")) &&
          !isEnglishSubtitleLanguage(String(sub.name ?? ""))
        ) {
          continue;
        }
        const captionUrl = makeProxyUrl(sub.url, params);
        if (seen.has(`caption:${captionUrl}`)) continue;
        seen.add(`caption:${captionUrl}`);
        captions.push({
          id: `community-${captions.length}`,
          type: /\.vtt(?:\?|$)/i.test(sub.url) ? "vtt" : "srt",
          url: captionUrl,
          language: "en",
          hasCorsRestrictions: false,
        });
        if (captions.length >= 3) break;
      }
    }
    if (isHls) {
      const playlist = makeProxyUrl(candidate.url, { ...params, rewrite: "m3u8" });
      if (seen.has(playlist)) continue;
      seen.add(playlist);
      output.push({
        id: output.length === 0 ? "primary" : `mirror-${output.length}`,
        type: "hls",
        playlist,
        flags: [flags.CORS_ALLOWED],
        captions,
      } as Stream);
    } else {
      const fileUrl = makeProxyUrl(candidate.url, params);
      if (seen.has(fileUrl)) continue;
      seen.add(fileUrl);
      const key = qualityKey(typeof candidate.quality === "string" ? candidate.quality : undefined);
      output.push({
        id: output.length === 0 ? "primary" : `mirror-${output.length}`,
        type: "file",
        qualities: { [key]: { type: "mp4", url: fileUrl } },
        flags: [flags.CORS_ALLOWED],
        captions,
      } as unknown as Stream);
    }
    if (output.length >= 12) break;
  }
  if (output.length === 0) throw new NotFoundError("No streams found");
  return { embeds: [], stream: output };
}

async function runNuvioProvider(ctx: ScrapeContext, code: string): Promise<SourcererOutput> {
  const media = ctx.media;
  const module = { exports: {} as Record<string, unknown> };
  const silent = {
    log: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  };
  const requireShim = (name: string) => {
    if (/cheerio/i.test(name)) return cheerio;
    throw new Error(`Unsupported module ${name}`);
  };
  const proxyFetch = buildProxyFetch();
  try {
    const loader = new Function(
      "module",
      "exports",
      "require",
      "fetch",
      "console",
      "process",
      "global",
      "self",
      "window",
      "navigator",
      code,
    );
    loader(
      module,
      module.exports,
      requireShim,
      proxyFetch,
      silent,
      { env: {} },
      globalThis,
      globalThis,
      globalThis,
      typeof navigator !== "undefined" ? navigator : undefined,
    );
  } catch (error) {
    throw new NotFoundError(error instanceof Error ? error.message : "Provider failed");
  }
  const exported = module.exports as {
    getStreams?: (...args: unknown[]) => Promise<unknown>;
    default?: { getStreams?: (...args: unknown[]) => Promise<unknown> };
  };
  const getStreams = exported.getStreams ?? exported.default?.getStreams;
  if (typeof getStreams !== "function") throw new NotFoundError("Provider has no getStreams");
  let result: unknown;
  try {
    result =
      media.type === "show"
        ? await getStreams(media.tmdbId, "tv", media.season.number, media.episode.number)
        : await getStreams(media.tmdbId, "movie");
  } catch (error) {
    throw new NotFoundError(error instanceof Error ? error.message : "No streams found");
  }
  return tizenStreamsToOutput(result);
}

async function scrapeTizen(ctx: ScrapeContext, repo: string, id: string): Promise<SourcererOutput> {
  const map = await loadTizenCodeMap(ctx);
  const code = map.get(`${repo}:${id}`);
  if (!code) throw new NotFoundError("Provider unavailable");
  return runNuvioProvider(ctx, code);
}

async function scrapeCb(ctx: ScrapeContext, file: string): Promise<SourcererOutput> {
  const code = await loadCbCode(ctx, file);
  return runNuvioProvider(ctx, code);
}

// ---------------------------------------------------------------------------
// Source-scout HTML embeds
// ---------------------------------------------------------------------------

async function scrapeScoutRecipe(
  ctx: ScrapeContext,
  recipe: (typeof scoutRecipes)[number],
): Promise<SourcererOutput> {
  const media = ctx.media;
  const scoutMedia = {
    type: media.type,
    tmdbId: media.tmdbId,
    title: media.title,
    releaseYear: media.releaseYear,
    imdbId: media.imdbId ?? "",
    originalLanguage: (media as { originalLanguage?: string }).originalLanguage ?? "en",
    season: media.type === "show" ? media.season.number : undefined,
    episode: media.type === "show" ? media.episode.number : undefined,
  };
  return scoutInternals.scrapeRecipe({ media: scoutMedia, proxiedFetcher: (url, ops) => ctx.proxiedFetcher(url, ops) }, recipe, media.type);
}

export function makeCommunitySources(): BuiltinSource[] {
  const sources: CommunitySource[] = [];
  for (const { repo, id, name } of tizenCatalogText) {
    if (!repo || !id) continue;
    const scrape = (ctx: ScrapeContext) => scrapeTizen(ctx, repo, id);
    sources.push(
      makeCommunitySource(`tizen-${repo}-${id}`, `${name} (${repo})`, ["movie", "show"], isAnimeOnlyProvider(id) ? guardAnimeSource(scrape) : scrape),
    );
  }
  for (const provider of cbProviders) {
    const scrape = (ctx: ScrapeContext) => scrapeCb(ctx, provider.file);
    sources.push(
      makeCommunitySource(`cb-${provider.id}`, `${provider.name} · CB`, ["movie", "show"], isAnimeOnlyProvider(provider.file) ? guardAnimeSource(scrape) : scrape),
    );
  }
  for (const recipe of scoutRecipes) {
    if (recipe.id === "vidzee") continue;
    const mediaTypes = scoutInternals.mediaTypesFor(recipe);
    if (mediaTypes.length === 0) continue;
    sources.push(
      makeCommunitySource(recipe.id, `${recipe.name} · Web`, mediaTypes, (ctx) => scrapeScoutRecipe(ctx, recipe)),
    );
  }
  return sources as unknown as BuiltinSource[];
}

export const communitySourceInternals = {
  tizenCatalogText,
  cbProviders,
  tizenStreamsToOutput,
};
