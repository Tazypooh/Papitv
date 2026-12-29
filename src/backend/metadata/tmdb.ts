import slugify from "slugify";

import { conf } from "@/setup/config";
import { MediaItem } from "@/utils/mediaTypes";

import { MWMediaMeta, MWMediaType, MWSeasonMeta } from "./types/mw";
import {
  ExternalIdMovieSearchResult,
  TMDBContentTypes,
  TMDBEpisodeShort,
  TMDBMediaResult,
  TMDBMovieData,
  TMDBMovieSearchResult,
  TMDBSearchResult,
  TMDBSeason,
  TMDBSeasonMetaResult,
  TMDBShowData,
  TMDBShowSearchResult,
} from "./types/tmdb";
import { mwFetch } from "../helpers/fetch";

export function mediaTypeToTMDB(type: MWMediaType): TMDBContentTypes {
  if (type === MWMediaType.MOVIE) return TMDBContentTypes.MOVIE;
  if (type === MWMediaType.SERIES) return TMDBContentTypes.TV;
  throw new Error("unsupported type");
}

export function mediaItemTypeToMediaType(type: MediaItem["type"]): MWMediaType {
  if (type === "movie") return MWMediaType.MOVIE;
  if (type === "show") return MWMediaType.SERIES;
  throw new Error("unsupported type");
}

export function TMDBMediaToMediaType(type: TMDBContentTypes): MWMediaType {
  if (type === TMDBContentTypes.MOVIE) return MWMediaType.MOVIE;
  if (type === TMDBContentTypes.TV) return MWMediaType.SERIES;
  throw new Error("unsupported type");
}

export function TMDBMediaToMediaItemType(type: TMDBContentTypes): MediaItem["type"] {
  if (type === TMDBContentTypes.MOVIE) return "movie";
  if (type === TMDBContentTypes.TV) return "show";
  throw new Error("unsupported type");
}

export function formatTMDBMeta(media: TMDBMediaResult, season?: TMDBSeasonMetaResult): MWMediaMeta {
  const type = TMDBMediaToMediaType(media.object_type);
  let seasons: undefined | MWSeasonMeta[];
  if (type === MWMediaType.SERIES) {
    seasons = media.seasons
      ?.sort((a, b) => a.season_number - b.season_number)
      .map(
        (v): MWSeasonMeta => ({
          title: v.title,
          id: v.id.toString(),
          number: v.season_number,
        }),
      );
  }

  return {
    title: media.title,
    id: media.id.toString(),
    year: media.original_release_date?.getFullYear()?.toString(),
    poster: media.poster,
    originalLanguage: media.original_language,
    type,
    seasons: seasons as any,
    seasonData: season
      ? {
          id: season.id.toString(),
          number: season.season_number,
          title: season.title,
          episodes: season.episodes
            .sort((a, b) => a.episode_number - b.episode_number)
            .map((v) => ({
              id: v.id.toString(),
              number: v.episode_number,
              title: v.title,
              air_date: v.air_date,
              thumbnail: getEpisodeImage(v.still_path),
              description: v.overview,
            })),
        }
      : (undefined as any),
  };
}

export function formatTMDBMetaToMediaItem(media: TMDBMediaResult): MediaItem {
  const type = TMDBMediaToMediaItemType(media.object_type);

  return {
    title: media.title,
    id: media.id.toString(),
    year: media.original_release_date?.getFullYear() ?? 0,
    release_date: media.original_release_date,
    poster: media.poster,
    type,
  };
}

export function TMDBIdToUrlId(type: MWMediaType, tmdbId: string, title: string) {
  return ["tmdb", mediaTypeToTMDB(type), tmdbId, slugify(title, { lower: true, strict: true })].join("-");
}

export function TMDBMediaToId(media: MWMediaMeta): string {
  return TMDBIdToUrlId(media.type, media.id, media.title);
}

export function mediaItemToId(media: MediaItem): string {
  return TMDBIdToUrlId(mediaItemTypeToMediaType(media.type), media.id, media.title);
}

export function decodeTMDBId(paramId: string): { id: string; type: MWMediaType } | null {
  const [prefix, type, id] = paramId.split("-", 3);
  if (prefix !== "tmdb") return null;
  let mediaType;
  try {
    mediaType = TMDBMediaToMediaType(type as TMDBContentTypes);
  } catch {
    return null;
  }
  return {
    type: mediaType,
    id,
  };
}

const tmdbBaseUrl1 = "https://api.themoviedb.org/3";
const tmdbBaseUrl2 = "https://api.tmdb.org/3";

const apiKey = conf().TMDB_READ_API_KEY;

const tmdbHeaders = {
  accept: "application/json",
  Authorization: `Bearer ${apiKey}`,
};

// Both hosts serve the same TMDB API. The second one is started as soon as the
// first fails or takes too long, so a browser that throttles or blocks one host
// (tracker protection, DNS filtering) never leaves the screen waiting.
const tmdbRaceDelayMs = 700;

async function get<T>(url: string, params?: object, signal?: AbortSignal): Promise<T> {
  if (!apiKey) throw new Error("TMDB API key not set");
  if (signal?.aborted) throw new Error("Request aborted");

  const request = (baseURL: string, timeoutMs: number) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    return mwFetch<T>(encodeURI(url), {
      headers: tmdbHeaders,
      baseURL,
      params: { ...params },
      signal: controller.signal,
    }).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    });
  };

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let startedSecond = false;
    let firstFailed = false;
    let secondFailed = false;
    let firstError: unknown;

    const settle = (value: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(fallbackTimer);
      resolve(value);
    };
    const rejectWhenBothFailed = () => {
      if (settled || !firstFailed || !secondFailed) return;
      settled = true;
      clearTimeout(fallbackTimer);
      reject(firstError ?? new Error("Could not reach TMDB"));
    };
    const startSecond = () => {
      if (startedSecond || settled) return;
      startedSecond = true;
      clearTimeout(fallbackTimer);
      request(tmdbBaseUrl2, 15000).then(settle, () => {
        secondFailed = true;
        rejectWhenBothFailed();
      });
    };
    const fallbackTimer = setTimeout(startSecond, tmdbRaceDelayMs);

    request(tmdbBaseUrl1, 9000).then(settle, (error) => {
      firstFailed = true;
      firstError = error;
      startSecond();
      rejectWhenBothFailed();
    });
  });
}

export async function multiSearch(query: string, signal?: AbortSignal): Promise<(TMDBMovieSearchResult | TMDBShowSearchResult)[]> {
  const data = await get<TMDBSearchResult>(
    "search/multi",
    {
      query,
      include_adult: false,
      language: "en-US",
      page: 1,
    },
    signal,
  );
  // filter out results that aren't movies or shows
  const results = data.results.filter((r) => r.media_type === TMDBContentTypes.MOVIE || r.media_type === TMDBContentTypes.TV);
  return results;
}

export async function generateQuickSearchMediaUrl(query: string): Promise<string | undefined> {
  const data = await multiSearch(query);
  if (data.length === 0) return undefined;
  const result = data[0];
  const title = result.media_type === TMDBContentTypes.MOVIE ? result.title : result.name;

  return `/media/${TMDBIdToUrlId(TMDBMediaToMediaType(result.media_type), result.id.toString(), title)}`;
}

export interface TMDBListResult {
  page: number;
  results: (TMDBMovieSearchResult | TMDBShowSearchResult)[];
  total_pages: number;
  total_results: number;
}

// List endpoints used by the recommendation shelves: trending, top rated,
// discover and per-title recommendations. Same auth/timeout handling as search.
export function getTmdbList(path: string, params?: Record<string, string | number>, signal?: AbortSignal): Promise<TMDBListResult> {
  return get<TMDBListResult>(path, params, signal);
}

export interface TMDBGenreListResult {
  genres: { id: number; name: string }[];
}

export function getTmdbGenres(type: "movie" | "tv"): Promise<TMDBGenreListResult> {
  return get<TMDBGenreListResult>(`/genre/${type}/list`);
}

export interface TMDBWatchProvider {
  provider_id: number;
  provider_name: string;
  logo_path: string | null;
  display_priority?: number;
}

export function getTmdbWatchProviders(type: "movie" | "tv"): Promise<{ results: TMDBWatchProvider[] }> {
  return get<{ results: TMDBWatchProvider[] }>(`/watch/providers/${type}`, { watch_region: "US", language: "en-US" });
}

export interface TMDBVideo {
  id?: string;
  key: string;
  name?: string;
  site: string;
  type: string;
  official?: boolean;
  published_at?: string;
}

// Trailers and clips for one title (YouTube keys for the hero background).
export function getTmdbVideos(type: "movie" | "tv", id: string): Promise<{ id: number; results: TMDBVideo[] }> {
  return get<{ id: number; results: TMDBVideo[] }>(`/${type}/${id}/videos`, { language: "en-US" });
}

// Conditional type which for inferring the return type based on the content type
type MediaDetailReturn<T extends TMDBContentTypes> = T extends TMDBContentTypes.MOVIE ? TMDBMovieData : T extends TMDBContentTypes.TV ? TMDBShowData : never;

type CacheEntry = { value: unknown; expiresAt: number };
const mediaDetailsCache = new Map<string, CacheEntry>();
const mediaDetailsRequests = new Map<string, Promise<unknown>>();
const seasonCache = new Map<string, CacheEntry>();
const seasonRequests = new Map<string, Promise<unknown>>();

function cachedRequest<T>(cache: Map<string, CacheEntry>, requests: Map<string, Promise<unknown>>, key: string, load: () => Promise<T>): Promise<T> {
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value as T);
  if (cached) cache.delete(key);

  const pending = requests.get(key);
  if (pending) return pending as Promise<T>;

  const request = load()
    .then((value) => {
      cache.set(key, { value, expiresAt: Date.now() + 10 * 60 * 1000 });
      return value;
    })
    .finally(() => requests.delete(key));
  requests.set(key, request);
  return request;
}

const DETAILS_STORAGE_PREFIX = "papitv-tmdb-details-v1:";
const DETAILS_STORAGE_TTL = 24 * 60 * 60 * 1000;

// Keep the persisted copy small: only the cast/crew the overview page shows.
function compactDetails<T extends TMDBMovieData | TMDBShowData>(details: T): T {
  const copy = { ...details } as T & { credits?: unknown; aggregate_credits?: unknown };
  const credits = (details as TMDBMovieData | TMDBShowData).credits;
  if (credits) {
    copy.credits = {
      cast: (credits.cast ?? []).slice(0, 12),
      crew: (credits.crew ?? []).filter((member) => member.job === "Director").slice(0, 3),
    };
  }
  const aggregate = (details as TMDBShowData).aggregate_credits;
  if (aggregate) {
    copy.aggregate_credits = { cast: (aggregate.cast ?? []).slice(0, 12) };
  }
  return copy as T;
}

function readStoredDetails<T>(storageKey: string): T | null {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const entry = JSON.parse(raw) as { t?: number; data?: T };
    if (!entry || typeof entry.t !== "number" || !entry.data) return null;
    if (Date.now() - entry.t > DETAILS_STORAGE_TTL) {
      window.localStorage.removeItem(storageKey);
      return null;
    }
    return entry.data;
  } catch {
    return null;
  }
}

function writeStoredDetails<T>(storageKey: string, data: T) {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify({ t: Date.now(), data }));
  } catch {
    // Storage full or blocked: the in-memory cache still works.
  }
}

export function getMediaDetails<T extends TMDBContentTypes, TReturn = MediaDetailReturn<T>>(id: string, type: T): Promise<TReturn> {
  const key = `${type}:${id}`;
  const storageKey = `${DETAILS_STORAGE_PREFIX}${key}`;
  const stored = readStoredDetails<TReturn>(storageKey);
  if (stored) return Promise.resolve(stored);

  return cachedRequest<TReturn>(mediaDetailsCache, mediaDetailsRequests, key, async () => {
    const data =
      type === TMDBContentTypes.MOVIE
        ? await get<TReturn>(`/movie/${id}`, { append_to_response: "external_ids,credits" })
        : await get<TReturn>(`/tv/${id}`, { append_to_response: "external_ids,credits,aggregate_credits" });
    const compact = compactDetails(data as unknown as TMDBMovieData | TMDBShowData) as unknown as TReturn;
    writeStoredDetails(storageKey, compact);
    return compact;
  });
}

type WatchService = { provider_id: number; provider_name: string; display_priority: number };
export type WatchOffers = Partial<Record<"free" | "ads" | "flatrate" | "rent" | "buy", WatchService[]>>;
const offersCache = new Map<string, CacheEntry>();
const offersRequests = new Map<string, Promise<unknown>>();

export function getWatchOffers(type: "movie" | "tv", id: string, region: string) {
  return cachedRequest(offersCache, offersRequests, `${type}:${id}`, () =>
    get<{ results: Record<string, WatchOffers> }>(`/${type}/${id}/watch/providers`),
  ).then((data) => data.results?.[region] ?? {} as WatchOffers);
}

export function getMediaPoster(posterPath: string | null): string | undefined {
  if (posterPath) return `https://image.tmdb.org/t/p/w342/${posterPath}`;
}

export function getMediaBackdrop(backdropPath: string | null | undefined, size: "w780" | "w1280" = "w1280"): string | undefined {
  if (backdropPath) return `https://image.tmdb.org/t/p/${size}/${backdropPath.replace(/^\/+/, "")}`;
}

export function getEpisodeImage(stillPath: string | null | undefined): string | undefined {
  if (stillPath) return `https://image.tmdb.org/t/p/w300/${stillPath.replace(/^\//, "")}`;
}

export function getEpisodes(id: string, season: number): Promise<TMDBEpisodeShort[]> {
  const key = `${id}:${season}`;
  return cachedRequest<TMDBEpisodeShort[]>(seasonCache, seasonRequests, key, async () => {
    const data = await get<TMDBSeason>(`/tv/${id}/season/${season}`);
    return data.episodes.map((e) => ({
      id: e.id,
      episode_number: e.episode_number,
      title: e.name,
      air_date: e.air_date,
      overview: e.overview,
      still_path: e.still_path,
    }));
  });
}

export async function getMovieFromExternalId(imdbId: string): Promise<string | undefined> {
  const data = await get<ExternalIdMovieSearchResult>(`/find/${imdbId}`, {
    external_source: "imdb_id",
  });

  const movie = data.movie_results[0];
  if (!movie) return undefined;

  return movie.id.toString();
}

export function formatTMDBSearchResult(result: TMDBMovieSearchResult | TMDBShowSearchResult, mediatype: TMDBContentTypes): TMDBMediaResult {
  const type = TMDBMediaToMediaType(mediatype);
  if (type === MWMediaType.SERIES) {
    const show = result as TMDBShowSearchResult;
    return {
      title: show.name,
      poster: getMediaPoster(show.poster_path),
      id: show.id,
      original_release_date: new Date(show.first_air_date),
      object_type: mediatype,
    };
  }

  const movie = result as TMDBMovieSearchResult;

  return {
    title: movie.title,
    poster: getMediaPoster(movie.poster_path),
    id: movie.id,
    original_release_date: new Date(movie.release_date),
    object_type: mediatype,
  };
}
