import { getTmdbGenres, getTmdbList, getTmdbWatchProviders } from "../metadata/tmdb";
import { MediaItem } from "@/utils/mediaTypes";
import { scoreTitlesForTaste, TasteRatingsInput, tmdbSearchResultToTasteTitle, toMediaItem } from "./feed";
import { RecommendationItem, TasteTitle } from "./types";

// Backs the Browse tab: trending, top rated, popular and "in cinemas / airing
// today" lists, a few fun collections, every genre and streaming service lists,
// for movies and TV shows. Each card gets the same personal match % as the home
// shelves.

export type BrowseType = "movie" | "show";
export type BrowseCategory = "trending" | "top" | "popular" | "now" | "gems" | "classics" | "anime";

export interface BrowseGenre {
  id: number;
  name: string;
}

export interface BrowseProvider {
  id: number;
  name: string;
  logo?: string;
}

export interface BrowseRequest {
  type: BrowseType;
  category: BrowseCategory;
  genreId?: number | null;
  providerId?: number | null;
  page?: number;
  ratings: Record<string, TasteRatingsInput>;
}

export interface BrowsePageResult {
  items: RecommendationItem[];
  page: number;
  totalPages: number;
}

const GENRE_TTL = 24 * 60 * 60 * 1000;
const genreCache = new Map<BrowseType, { ts: number; genres: BrowseGenre[] }>();
const genreRequests = new Map<BrowseType, Promise<BrowseGenre[]>>();

export function loadBrowseGenres(type: BrowseType): Promise<BrowseGenre[]> {
  const cached = genreCache.get(type);
  if (cached && Date.now() - cached.ts < GENRE_TTL) return Promise.resolve(cached.genres);
  const pending = genreRequests.get(type);
  if (pending) return pending;

  const request = getTmdbGenres(type === "show" ? "tv" : "movie")
    .then((data) => {
      const genres = (data.genres || [])
        .filter((genre) => genre && genre.id && genre.name)
        .map((genre) => ({ id: genre.id, name: genre.name }))
        .sort((a, b) => a.name.localeCompare(b.name));
      genreCache.set(type, { ts: Date.now(), genres });
      return genres;
    })
    .finally(() => genreRequests.delete(type));

  genreRequests.set(type, request);
  return request;
}

const PROVIDER_REGION = "US";
const PROVIDER_TTL = 24 * 60 * 60 * 1000;
// The services people look for first, ahead of the long tail TMDB reports.
const POPULAR_PROVIDERS = [
  "Netflix",
  "Amazon Prime Video",
  "Disney Plus",
  "Max",
  "Hulu",
  "Apple TV",
  "Apple TV+",
  "Paramount Plus",
  "Peacock Premium",
  "Peacock",
  "Crunchyroll",
  "Pluto TV",
  "Tubi",
  "Plex",
  "Starz",
  "Mubi",
  "Shudder",
];
const providerCache = new Map<BrowseType, { ts: number; providers: BrowseProvider[] }>();
const providerRequests = new Map<BrowseType, Promise<BrowseProvider[]>>();

export function loadBrowseProviders(type: BrowseType): Promise<BrowseProvider[]> {
  const cached = providerCache.get(type);
  if (cached && Date.now() - cached.ts < PROVIDER_TTL) return Promise.resolve(cached.providers);
  const pending = providerRequests.get(type);
  if (pending) return pending;

  const request = getTmdbWatchProviders(type === "show" ? "tv" : "movie")
    .then((data) => {
      const popularOrder = new Map(POPULAR_PROVIDERS.map((name, index) => [name, index]));
      const providers = (data.results || [])
        .filter((entry) => entry && entry.provider_id && entry.provider_name)
        .sort((a, b) => {
          const rankA = popularOrder.get(a.provider_name) ?? POPULAR_PROVIDERS.length;
          const rankB = popularOrder.get(b.provider_name) ?? POPULAR_PROVIDERS.length;
          if (rankA !== rankB) return rankA - rankB;
          return (a.display_priority ?? 999) - (b.display_priority ?? 999);
        })
        .slice(0, 30)
        .map((entry) => ({
          id: entry.provider_id,
          name: entry.provider_name,
          logo: entry.logo_path ? `https://image.tmdb.org/t/p/w154${entry.logo_path}` : undefined,
        }));
      providerCache.set(type, { ts: Date.now(), providers });
      return providers;
    })
    .finally(() => providerRequests.delete(type));

  providerRequests.set(type, request);
  return request;
}

function isoDate(daysFromNow: number): string {
  const date = new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function listRequest(
  type: BrowseType,
  category: BrowseCategory,
  genreId: number | null,
  providerId: number | null,
  page: number,
): { path: string; params: Record<string, string | number>; filterGenre?: number } {
  const kind = type === "show" ? "tv" : "movie";
  const dateField = type === "show" ? "first_air_date" : "primary_release_date";

  // A streaming service narrows any list to what is available on it.
  if (providerId) {
    const params: Record<string, string | number> = {
      with_watch_providers: providerId,
      watch_region: PROVIDER_REGION,
      sort_by: category === "top" || category === "classics" ? "vote_average.desc" : "popularity.desc",
      "vote_count.gte": 20,
      include_adult: "false",
      page,
    };
    if (genreId) params.with_genres = genreId;
    if (category === "classics") {
      params[`${dateField}.gte`] = "1980-01-01";
      params[`${dateField}.lte`] = "1999-12-31";
    }
    return { path: `/discover/${kind}`, params };
  }

  // Hidden gems: highly rated titles most people have not voted on yet.
  if (category === "gems") {
    const params: Record<string, string | number> = {
      sort_by: "vote_average.desc",
      "vote_average.gte": 7.5,
      "vote_count.gte": 300,
      "vote_count.lte": 3000,
      include_adult: "false",
      page,
    };
    if (genreId) params.with_genres = genreId;
    return { path: `/discover/${kind}`, params };
  }

  // Throwbacks: the well-loved hits of the 80s and 90s.
  if (category === "classics") {
    const params: Record<string, string | number> = {
      sort_by: "vote_average.desc",
      "vote_count.gte": 1500,
      [`${dateField}.gte`]: "1980-01-01",
      [`${dateField}.lte`]: "1999-12-31",
      include_adult: "false",
      page,
    };
    if (genreId) params.with_genres = genreId;
    return { path: `/discover/${kind}`, params };
  }

  // Animation: Japanese animation, a genre pick can only narrow it further.
  if (category === "anime") {
    return {
      path: `/discover/${kind}`,
      params: {
        with_genres: genreId ? `${genreId},16` : "16",
        with_original_language: "ja",
        sort_by: "popularity.desc",
        "vote_count.gte": 50,
        include_adult: "false",
        page,
      },
    };
  }

  if (genreId) {
    if (category === "top") {
      return {
        path: `/discover/${kind}`,
        params: {
          with_genres: genreId,
          sort_by: "vote_average.desc",
          "vote_count.gte": 300,
          include_adult: "false",
          page,
        },
      };
    }

    if (category === "popular") {
      return {
        path: `/discover/${kind}`,
        params: {
          with_genres: genreId,
          sort_by: "popularity.desc",
          "vote_count.gte": 50,
          include_adult: "false",
          page,
        },
      };
    }

    if (category === "now") {
      // "In cinemas / Airing today" have no genre parameter, so filter the list here.
      return {
        path: type === "show" ? "/tv/airing_today" : "/movie/now_playing",
        params: { page },
        filterGenre: genreId,
      };
    }

    // Trending + genre: released in the last 6 months, most popular first.
    return {
      path: `/discover/${kind}`,
      params: {
        with_genres: genreId,
        sort_by: "popularity.desc",
        "vote_count.gte": 50,
        [`${dateField}.gte`]: isoDate(-180),
        [`${dateField}.lte`]: isoDate(0),
        include_adult: "false",
        page,
      },
    };
  }

  if (category === "top") {
    return {
      path: `/discover/${kind}`,
      params: {
        sort_by: "vote_average.desc",
        "vote_count.gte": type === "show" ? 2000 : 5000,
        include_adult: "false",
        page,
      },
    };
  }

  if (category === "popular") {
    return { path: `/${kind}/popular`, params: { page } };
  }

  if (category === "now") {
    return { path: type === "show" ? "/tv/airing_today" : "/movie/now_playing", params: { page } };
  }

  return { path: `/trending/${kind}/week`, params: { page } };
}

export async function loadBrowsePage(request: BrowseRequest): Promise<BrowsePageResult> {
  const page = Math.max(1, request.page || 1);
  const { path, params, filterGenre } = listRequest(
    request.type,
    request.category,
    request.genreId ?? null,
    request.providerId ?? null,
    page,
  );
  const data = await getTmdbList(path, params);
  const kind = request.type === "show" ? "tv" : "movie";

  let titles: TasteTitle[] = (data.results || [])
    .map((item) => tmdbSearchResultToTasteTitle(item, kind))
    .filter((title): title is TasteTitle => title !== null && Boolean(title.poster));

  if (filterGenre) {
    titles = titles.filter((title) => title.genres.includes(filterGenre));
  }

  const scores = await scoreTitlesForTaste(titles, request.ratings);
  const items: RecommendationItem[] = titles.map((title) => ({
    title,
    media: toMediaItem(title),
    matchPct: scores.get(title.key) ?? 0,
  }));

  return {
    items,
    page: data.page || page,
    totalPages: Math.min(data.total_pages || 1, 500),
  };
}

/** Picks a random well-liked movie or show for the dice button on the home bar. */
export async function loadRandomTitle(): Promise<MediaItem | null> {
  const type: BrowseType = Math.random() < 0.5 ? "movie" : "show";
  const kind = type === "show" ? "tv" : "movie";
  const params: Record<string, string | number> = {
    sort_by: "popularity.desc",
    "vote_count.gte": 200,
    "vote_average.gte": 6.5,
    include_adult: "false",
    page: 1,
  };
  const first = await getTmdbList(`/discover/${kind}`, params);
  const totalPages = Math.max(1, Math.min(20, first.total_pages || 1));
  const page = 1 + Math.floor(Math.random() * totalPages);
  const data = page === 1 ? first : await getTmdbList(`/discover/${kind}`, { ...params, page });
  const titles = (data.results || [])
    .map((item) => tmdbSearchResultToTasteTitle(item, kind))
    .filter((title): title is TasteTitle => title !== null && Boolean(title.poster));
  if (titles.length === 0) return null;
  return toMediaItem(titles[Math.floor(Math.random() * titles.length)]);
}
