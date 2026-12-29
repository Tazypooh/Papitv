import { getTmdbGenres, getTmdbList } from "../metadata/tmdb";
import { scoreTitlesForTaste, TasteRatingsInput, tmdbSearchResultToTasteTitle, toMediaItem } from "./feed";
import { RecommendationItem, TasteTitle } from "./types";

// Backs the Browse tab: trending, top rated, popular and "in cinemas / airing
// today" lists plus every genre, for movies and TV shows. Each card gets the
// same personal match % as the home shelves.

export type BrowseType = "movie" | "show";
export type BrowseCategory = "trending" | "top" | "popular" | "now";

export interface BrowseGenre {
  id: number;
  name: string;
}

export interface BrowseRequest {
  type: BrowseType;
  category: BrowseCategory;
  genreId?: number | null;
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

function isoDate(daysFromNow: number): string {
  const date = new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function listRequest(
  type: BrowseType,
  category: BrowseCategory,
  genreId: number | null,
  page: number,
): { path: string; params: Record<string, string | number>; filterGenre?: number } {
  const kind = type === "show" ? "tv" : "movie";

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
    const dateField = type === "show" ? "first_air_date" : "primary_release_date";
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
  const { path, params, filterGenre } = listRequest(request.type, request.category, request.genreId ?? null, page);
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
