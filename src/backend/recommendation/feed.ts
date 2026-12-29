import { MediaItem } from "@/utils/mediaTypes";

import { getMediaDetails, getMediaPoster, getTmdbList } from "../metadata/tmdb";
import { TMDBContentTypes, TMDBMovieData, TMDBMovieSearchResult, TMDBShowData, TMDBShowSearchResult } from "../metadata/types/tmdb";
import { buildPredictionContext, diversifyTitles, predictTitle, PredictionContext } from "./engine";
import { RatedTitle, RecommendationFeed, RecommendationItem, TasteMediaType, TasteTitle } from "./types";

// Feeds the home screen with:
//   - "Recommended for you": trending, top rated and taste-driven discovery +
//     TMDB "more like this" for the titles you loved, ranked by predicted match
//   - "Top movies" / "Top TV shows": TMDB's all-time top rated, each with your
//     personal match %
// Every title is scored with the taste engine in ./engine.ts.

const FOR_YOU_COUNT = 12;
const TOP_COUNT = 8;
const META_CACHE_KEY = "papitv-taste-meta-v1";
const META_TTL = 30 * 24 * 60 * 60 * 1000;
const POOL_TTL = 10 * 60 * 1000;
const FEED_TTL = 10 * 60 * 1000;

export interface TitleMeta {
  genres: number[];
  vote: number;
  voteCount?: number;
  popularity?: number;
  year?: number;
}

interface MetaCacheEntry extends TitleMeta {
  t: number;
}

export interface TitleMatchInput {
  tmdbId: string;
  type: TasteMediaType;
  title: string;
  year?: number;
  poster?: string;
}

export interface TasteRatingsInput {
  stars: number;
  title: string;
  year?: number;
  poster?: string;
  type: TasteMediaType;
  updatedAt: number;
}

function safeYear(date?: string): number | undefined {
  if (!date) return undefined;
  const year = parseInt(String(date).slice(0, 4), 10);
  return Number.isFinite(year) && year > 1800 ? year : undefined;
}

function toTasteType(type: "movie" | "tv"): TasteMediaType {
  return type === "tv" ? "show" : "movie";
}

function fromTmdbListItem(item: TMDBMovieSearchResult | TMDBShowSearchResult, type: "movie" | "tv"): TasteTitle | null {
  if (!item || !item.id) return null;
  const title = type === "movie" ? (item as TMDBMovieSearchResult).title : (item as TMDBShowSearchResult).name;
  if (!title) return null;
  const date = type === "movie" ? (item as TMDBMovieSearchResult).release_date : (item as TMDBShowSearchResult).first_air_date;
  return {
    key: `${toTasteType(type)}:${item.id}`,
    tmdbId: String(item.id),
    type: toTasteType(type),
    title,
    year: safeYear(date),
    poster: item.poster_path ? getMediaPoster(item.poster_path) : undefined,
    genres: Array.isArray(item.genre_ids) ? item.genre_ids : [],
    vote: item.vote_average || 0,
    voteCount: item.vote_count,
    popularity: item.popularity,
  };
}

export function toMediaItem(title: TasteTitle): MediaItem {
  return {
    id: title.tmdbId,
    title: title.title,
    year: title.year,
    poster: title.poster,
    type: title.type,
  };
}

// Turn a raw TMDB list entry (trending, discover, genre, ...) into the shape the
// taste engine works with. Used by the browse page as well as the home feed.
export function tmdbSearchResultToTasteTitle(item: TMDBMovieSearchResult | TMDBShowSearchResult, type: "movie" | "tv"): TasteTitle | null {
  return fromTmdbListItem(item, type);
}

// Score an arbitrary list of titles against the user's ratings (0-100 match).
// Reuses the feed's IDF context when the same ratings already produced one.
export async function scoreTitlesForTaste(titles: TasteTitle[], ratings: Record<string, TasteRatingsInput>): Promise<Map<string, number>> {
  const scored = new Map<string, number>();
  if (!titles.length) return scored;
  const signature = ratingsSignature(ratings);
  let ctx = ctxCache.get(signature);
  if (!ctx) {
    const rated = await buildRatedTitles(ratings);
    ctx = buildPredictionContext(rated, [...titles, ...rated.map((entry) => entry.title)]);
    rememberContext(signature, ctx);
  }
  titles.forEach((title) => {
    scored.set(title.key, predictTitle(title, ctx).pct);
  });
  return scored;
}

export function ratingsSignature(ratings: Record<string, TasteRatingsInput>): string {
  return Object.keys(ratings)
    .sort()
    .map((key) => `${key}=${ratings[key].stars}`)
    .join(",");
}

// ------------------------------------------------------------ title details
function loadMetaCache(): Record<string, MetaCacheEntry> {
  try {
    const raw = window.localStorage.getItem(META_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, MetaCacheEntry>) : {};
  } catch {
    return {};
  }
}

function saveMetaCache(cache: Record<string, MetaCacheEntry>) {
  try {
    const keys = Object.keys(cache);
    const trimmed: Record<string, MetaCacheEntry> = {};
    keys.slice(-250).forEach((key) => {
      trimmed[key] = cache[key];
    });
    window.localStorage.setItem(META_CACHE_KEY, JSON.stringify(trimmed));
  } catch {
    // Storage full or blocked - the in-memory lookup still works.
  }
}

async function fetchTitleMeta(tmdbId: string, type: TasteMediaType): Promise<TitleMeta | null> {
  const cacheKey = `${type}:${tmdbId}`;
  const cache = loadMetaCache();
  const hit = cache[cacheKey];
  if (hit && Date.now() - hit.t < META_TTL) {
    return { genres: hit.genres, vote: hit.vote, voteCount: hit.voteCount, popularity: hit.popularity, year: hit.year };
  }
  try {
    const details = await getMediaDetails(tmdbId, type === "movie" ? TMDBContentTypes.MOVIE : TMDBContentTypes.TV);
    const movie = details as TMDBMovieData;
    const show = details as TMDBShowData;
    const meta: TitleMeta = {
      genres: (details.genres || []).map((genre) => genre.id),
      vote: details.vote_average || 0,
      voteCount: details.vote_count,
      popularity: details.popularity,
      year: safeYear(type === "movie" ? movie.release_date : show.first_air_date),
    };
    cache[cacheKey] = { ...meta, t: Date.now() };
    saveMetaCache(cache);
    return meta;
  } catch {
    return null;
  }
}

async function buildRatedTitles(ratings: Record<string, TasteRatingsInput>): Promise<RatedTitle[]> {
  const entries = Object.entries(ratings);
  const resolved = await Promise.all(
    entries.map(async ([key, entry]): Promise<RatedTitle | null> => {
      const stars = Number(entry.stars);
      if (!Number.isFinite(stars) || stars < 1 || stars > 5) return null;
      const type: TasteMediaType = entry.type === "show" ? "show" : "movie";
      const tmdbId = key.includes(":") ? key.split(":")[1] : key;
      if (!/^\d+$/.test(tmdbId)) return null;
      const meta = await fetchTitleMeta(tmdbId, type);
      if (!meta) return null;
      return {
        stars,
        title: {
          key: `${type}:${tmdbId}`,
          tmdbId,
          type,
          title: entry.title,
          year: entry.year ?? meta.year,
          poster: entry.poster,
          genres: meta.genres,
          vote: meta.vote,
          voteCount: meta.voteCount,
          popularity: meta.popularity,
        },
      };
    }),
  );
  return resolved.filter((value): value is RatedTitle => Boolean(value));
}

// --------------------------------------------------------------- pool caches
const poolCache = new Map<string, { ts: number; titles: TasteTitle[] }>();

async function getPool(key: string, load: () => Promise<TasteTitle[]>): Promise<TasteTitle[]> {
  const hit = poolCache.get(key);
  if (hit && Date.now() - hit.ts < POOL_TTL) return hit.titles;
  const titles = await load();
  if (titles.length) {
    poolCache.set(key, { ts: Date.now(), titles });
    if (poolCache.size > 60) poolCache.delete(poolCache.keys().next().value as string);
  }
  return titles;
}

async function fetchList(
  path: string,
  params: Record<string, string | number> | undefined,
  type: "movie" | "tv",
): Promise<TasteTitle[]> {
  const data = await getTmdbList(path, params);
  return (data.results || [])
    .map((item) => fromTmdbListItem(item, type))
    .filter((value): value is TasteTitle => value !== null && Boolean(value.poster));
}

function topGenresFromLiked(liked: RatedTitle[]): number[] {
  const counts = new Map<number, number>();
  liked.forEach((rated) => {
    rated.title.genres.forEach((genre) => {
      counts.set(genre, (counts.get(genre) || 0) + 1);
    });
  });
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([genre]) => genre);
}

// ------------------------------------------------------------------ contexts
const ctxCache = new Map<string, PredictionContext>();

function rememberContext(signature: string, ctx: PredictionContext) {
  ctxCache.set(signature, ctx);
  if (ctxCache.size > 5) ctxCache.delete(ctxCache.keys().next().value as string);
}

// ------------------------------------------------------------------- the feed
const feedCache = new Map<string, { expiresAt: number; feed: RecommendationFeed }>();
const feedRequests = new Map<string, Promise<RecommendationFeed>>();

function feedSignature(ratings: Record<string, TasteRatingsInput>, excludeKeys: Set<string>): string {
  return `${ratingsSignature(ratings)}|${[...excludeKeys].sort().join(",")}`;
}

export function loadRecommendationFeed(
  ratings: Record<string, TasteRatingsInput>,
  excludeKeys: Set<string> = new Set(),
): Promise<RecommendationFeed> {
  const signature = feedSignature(ratings, excludeKeys);
  const cached = feedCache.get(signature);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.feed);
  if (cached) feedCache.delete(signature);

  const pending = feedRequests.get(signature);
  if (pending) return pending;

  const request = buildFeed(ratings, excludeKeys)
    .then((feed) => {
      if (feed.forYou.length || feed.topMovies.length || feed.topShows.length) {
        feedCache.set(signature, { expiresAt: Date.now() + FEED_TTL, feed });
        if (feedCache.size > 12) feedCache.delete(feedCache.keys().next().value as string);
      }
      return feed;
    })
    .finally(() => feedRequests.delete(signature));

  feedRequests.set(signature, request);
  return request;
}

async function buildFeed(ratings: Record<string, TasteRatingsInput>, excludeKeys: Set<string>): Promise<RecommendationFeed> {
  const rated = await buildRatedTitles(ratings);
  const ratedKeys = new Set(rated.map((entry) => entry.title.key));
  const ratedCount = rated.length;

  // Liked titles drive the "more like this" and genre discovery requests.
  const liked = rated
    .filter((entry) => entry.stars >= 4)
    .sort((a, b) => b.stars - a.stars || (b.title.popularity || 0) - (a.title.popularity || 0));

  const topGenres = topGenresFromLiked(liked);

  const pools: Record<string, Promise<TasteTitle[]>> = {
    trendingMovies: getPool("trending:movie", () => fetchList("/trending/movie/week", { page: 1 }, "movie")),
    trendingTv: getPool("trending:tv", () => fetchList("/trending/tv/week", { page: 1 }, "tv")),
    // All-time top lists: highest rated titles that a lot of people voted on.
    topMovies: getPool("top:movie", () =>
      fetchList("/discover/movie", { sort_by: "vote_average.desc", "vote_count.gte": 5000, include_adult: "false", page: 1 }, "movie"),
    ),
    topShows: getPool("top:tv", () =>
      fetchList("/discover/tv", { sort_by: "vote_average.desc", "vote_count.gte": 2000, page: 1 }, "tv"),
    ),
  };

  liked.slice(0, 2).forEach((entry, index) => {
    const kind = entry.title.type === "show" ? "tv" : "movie";
    pools[`because:${index}`] = getPool(`recs:${kind}:${entry.title.tmdbId}`, () =>
      fetchList(`/${kind}/${entry.title.tmdbId}/recommendations`, { page: 1 }, kind),
    );
  });

  if (topGenres.length) {
    const withGenres = topGenres.join(",");
    pools.discoverMovies = getPool(`discover:movie:${withGenres}`, () =>
      fetchList("/discover/movie", { with_genres: withGenres, sort_by: "popularity.desc", "vote_count.gte": 200, page: 1 }, "movie"),
    );
    pools.discoverShows = getPool(`discover:tv:${withGenres}`, () =>
      fetchList("/discover/tv", { with_genres: withGenres, sort_by: "popularity.desc", "vote_count.gte": 150, page: 1 }, "tv"),
    );
  }

  const names = Object.keys(pools);
  const settled = await Promise.allSettled(names.map((name) => pools[name]));
  const byPool: Record<string, TasteTitle[]> = {};
  names.forEach((name, index) => {
    const result = settled[index];
    byPool[name] = result.status === "fulfilled" ? result.value : [];
  });

  const topMoviesPool = byPool.topMovies || [];
  const topShowsPool = byPool.topShows || [];

  // Candidate pool for "Recommended for you" (everything we fetched, deduped).
  const candidates = new Map<string, TasteTitle>();
  names.forEach((name) => {
    if (name === "topMovies" || name === "topShows") return;
    (byPool[name] || []).forEach((title) => {
      if (!candidates.has(title.key)) candidates.set(title.key, title);
    });
  });

  if (candidates.size === 0 && topMoviesPool.length === 0 && topShowsPool.length === 0) {
    return { forYou: [], topMovies: [], topShows: [], ratedCount };
  }

  // IDF context over everything we know right now.
  const corpus = [...candidates.values(), ...topMoviesPool, ...topShowsPool, ...rated.map((entry) => entry.title)];
  const ctx = buildPredictionContext(rated, corpus);
  rememberContext(ratingsSignature(ratings), ctx);

  const scoreItem = (title: TasteTitle): RecommendationItem => ({
    title,
    media: toMediaItem(title),
    matchPct: predictTitle(title, ctx).pct,
  });

  // ── Recommended for you ──
  const forYouPool: RecommendationItem[] = [...candidates.values()]
    .filter((title) => !ratedKeys.has(title.key) && !excludeKeys.has(title.key))
    .map(scoreItem)
    .sort((a, b) => b.matchPct - a.matchPct);
  const forYou = ratedCount >= 1 ? diversifyTitles(forYouPool, FOR_YOU_COUNT, ctx) : coldStartForYou(byPool, ratedKeys, excludeKeys, scoreItem);

  // ── Top movies / Top TV shows (curated order, personal match % on each) ──
  const topMovies = topMoviesPool.slice(0, TOP_COUNT).map(scoreItem);
  const topShows = topShowsPool.slice(0, TOP_COUNT).map(scoreItem);

  return { forYou, topMovies, topShows, ratedCount };
}

// Before there is enough taste data (2+ ratings), follow TMDB's weekly trending
// order - a familiar mix of what is hot right now, movies and shows alternating
// - instead of sorting by the community score, and show the match % on each.
function coldStartForYou(
  byPool: Record<string, TasteTitle[]>,
  ratedKeys: Set<string>,
  excludeKeys: Set<string>,
  scoreItem: (title: TasteTitle) => RecommendationItem,
): RecommendationItem[] {
  const movies = byPool.trendingMovies || [];
  const shows = byPool.trendingTv || [];
  const result: RecommendationItem[] = [];
  const seen = new Set<string>();
  const maxLength = Math.max(movies.length, shows.length);
  for (let index = 0; index < maxLength && result.length < FOR_YOU_COUNT; index += 1) {
    [movies[index], shows[index]].forEach((title) => {
      if (!title || result.length >= FOR_YOU_COUNT) return;
      if (seen.has(title.key) || ratedKeys.has(title.key) || excludeKeys.has(title.key)) return;
      seen.add(title.key);
      result.push(scoreItem(title));
    });
  }
  return result;
}

// ---------------------------------------------------- single title match %%
// Used by the player's rating panel. Reuses the feed's IDF context when the
// same ratings produced one, so the number matches the cards on the home page.
export async function loadTitleMatch(input: TitleMatchInput, ratings: Record<string, TasteRatingsInput>): Promise<number | null> {
  if (!input.tmdbId || !/^\d+$/.test(input.tmdbId)) return null;
  const meta = await fetchTitleMeta(input.tmdbId, input.type);
  if (!meta) return null;
  const candidate: TasteTitle = {
    key: `${input.type}:${input.tmdbId}`,
    tmdbId: input.tmdbId,
    type: input.type,
    title: input.title,
    year: input.year ?? meta.year,
    poster: input.poster,
    genres: meta.genres,
    vote: meta.vote,
    voteCount: meta.voteCount,
    popularity: meta.popularity,
  };
  const signature = ratingsSignature(ratings);
  let ctx = ctxCache.get(signature);
  if (!ctx) {
    const rated = await buildRatedTitles(ratings);
    ctx = buildPredictionContext(rated, [...rated.map((entry) => entry.title), candidate]);
    rememberContext(signature, ctx);
  }
  return predictTitle(candidate, ctx).pct;
}
