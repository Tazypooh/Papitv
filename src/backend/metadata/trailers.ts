import { getMediaBackdrop, getMediaPoster, getTmdbList, getTmdbVideos, TMDBVideo } from "./tmdb";
import { TMDBContentTypes, TMDBMovieSearchResult, TMDBShowSearchResult } from "./types/tmdb";
import { MediaItem } from "@/utils/mediaTypes";

// Feeds the home hero's background player: a random title from the top of
// TMDB's trending list that has an official YouTube trailer.

export interface TrendingTrailer {
  media: MediaItem;
  title: string;
  overview?: string;
  backdrop?: string;
  youtubeKey: string;
}

interface TrendingCandidate {
  media: MediaItem;
  title: string;
  overview?: string;
  backdrop?: string;
  popularity: number;
}

const TRENDING_TTL = 15 * 60 * 1000;
const VIDEO_TTL = 6 * 60 * 60 * 1000;
// How many of the most popular trending titles are shuffled and checked.
const TOP_TRENDING_POOL = 16;
const MAX_VIDEO_ATTEMPTS = 4;

let trendingCache: { ts: number; candidates: TrendingCandidate[] } | null = null;
let trendingRequest: Promise<TrendingCandidate[]> | null = null;
const videoKeys = new Map<string, { ts: number; key: string | null }>();
const videoRequests = new Map<string, Promise<string | null>>();

function yearOf(date?: string): number | undefined {
  if (!date) return undefined;
  const year = parseInt(String(date).slice(0, 4), 10);
  return Number.isFinite(year) && year > 1800 ? year : undefined;
}

function candidateFromTrending(item: TMDBMovieSearchResult | TMDBShowSearchResult): TrendingCandidate | null {
  const mediaType = item.media_type;
  if (mediaType !== TMDBContentTypes.MOVIE && mediaType !== TMDBContentTypes.TV) return null;
  const isShow = mediaType === TMDBContentTypes.TV;
  const show = item as TMDBShowSearchResult;
  const movie = item as TMDBMovieSearchResult;
  const title = isShow ? show.name : movie.title;
  if (!title) return null;
  const date = isShow ? show.first_air_date : movie.release_date;
  return {
    media: {
      id: String(item.id),
      title,
      year: yearOf(date),
      poster: item.poster_path ? getMediaPoster(item.poster_path) : undefined,
      type: isShow ? "show" : "movie",
    },
    title,
    overview: item.overview || undefined,
    backdrop: getMediaBackdrop(item.backdrop_path),
    popularity: item.popularity || 0,
  };
}

function loadTrendingCandidates(): Promise<TrendingCandidate[]> {
  if (trendingCache && Date.now() - trendingCache.ts < TRENDING_TTL) return Promise.resolve(trendingCache.candidates);
  if (trendingRequest) return trendingRequest;

  trendingRequest = getTmdbList("/trending/all/week", { page: 1 })
    .then((data) => {
      const candidates = (data.results || [])
        .map((item) => candidateFromTrending(item))
        .filter((candidate): candidate is TrendingCandidate => candidate !== null)
        .sort((a, b) => b.popularity - a.popularity);
      trendingCache = { ts: Date.now(), candidates };
      return candidates;
    })
    .finally(() => {
      trendingRequest = null;
    });

  return trendingRequest;
}

const TRAILER_RANK: Record<string, number> = { Trailer: 0, Teaser: 1 };

// Prefers official trailers over teasers, newest first among the same kind.
export function pickTrailerKey(videos: TMDBVideo[] | undefined): string | null {
  const candidates = (videos || []).filter(
    (video) =>
      video &&
      video.site === "YouTube" &&
      typeof video.key === "string" &&
      /^[A-Za-z0-9_-]{6,}$/.test(video.key) &&
      (video.type === "Trailer" || video.type === "Teaser"),
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const rankDiff = (TRAILER_RANK[a.type] ?? 9) - (TRAILER_RANK[b.type] ?? 9);
    if (rankDiff !== 0) return rankDiff;
    const officialDiff = (b.official ? 1 : 0) - (a.official ? 1 : 0);
    if (officialDiff !== 0) return officialDiff;
    return String(b.published_at ?? "").localeCompare(String(a.published_at ?? ""));
  });
  return candidates[0].key ?? null;
}

function loadTrailerKey(media: MediaItem): Promise<string | null> {
  const cacheKey = `${media.type}:${media.id}`;
  const hit = videoKeys.get(cacheKey);
  if (hit && Date.now() - hit.ts < VIDEO_TTL) return Promise.resolve(hit.key);
  const pending = videoRequests.get(cacheKey);
  if (pending) return pending;

  const request = getTmdbVideos(media.type === "show" ? "tv" : "movie", media.id)
    .then((data) => {
      const key = pickTrailerKey(data.results);
      videoKeys.set(cacheKey, { ts: Date.now(), key });
      return key;
    })
    .finally(() => {
      videoRequests.delete(cacheKey);
    });

  videoRequests.set(cacheKey, request);
  return request;
}

function shuffled<T>(input: T[]): T[] {
  const output = [...input];
  for (let index = output.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [output[index], output[swap]] = [output[swap], output[index]];
  }
  return output;
}

function chooseCandidates(candidates: TrendingCandidate[], seen: Set<string>): TrendingCandidate[] {
  const unseen = candidates.filter((candidate) => !seen.has(`${candidate.media.type}:${candidate.media.id}`));
  // Only the hottest titles: shuffle the top of the trending list so the pick
  // is random but still trending, then check a few for a trailer.
  const pool = (unseen.length > 0 ? unseen : candidates).slice(0, TOP_TRENDING_POOL);
  return shuffled(pool).slice(0, MAX_VIDEO_ATTEMPTS);
}

export async function loadTrendingTrailer(seen: Set<string> = new Set()): Promise<TrendingTrailer | null> {
  try {
    const candidates = await loadTrendingCandidates();
    const choices = chooseCandidates(candidates, seen);
    if (choices.length === 0) return null;
    const keys = await Promise.all(choices.map((choice) => loadTrailerKey(choice.media).catch(() => null)));
    const index = keys.findIndex((key) => Boolean(key));
    if (index < 0) return null;
    const choice = choices[index];
    return {
      media: choice.media,
      title: choice.title,
      overview: choice.overview,
      backdrop: choice.backdrop,
      youtubeKey: keys[index] as string,
    };
  } catch {
    // Offline or TMDB unavailable: the hero keeps its plain background.
    return null;
  }
}
