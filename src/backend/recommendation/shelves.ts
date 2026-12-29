import { TMDBContentTypes } from "../metadata/types/tmdb";
import { getTmdbList } from "../metadata/tmdb";
import { ratingsSignature, scoreTitlesForTaste, TasteRatingsInput, tmdbSearchResultToTasteTitle, toMediaItem } from "./feed";
import { RecommendationItem, TasteTitle } from "./types";

// Extra home rows in the style of streaming apps: today's Top 10, "Because you
// watched ..." picks and mood collections built from TMDB discover. Every row
// is scored with the same taste engine as the other shelves.

export interface WatchSeed {
  id: string;
  type: "movie" | "show";
  title: string;
}

export interface MoodCollection {
  id: string;
  labelKey: string;
  movieGenres: number[];
  tvGenres: number[];
}

// TMDB uses different genre ids for movies and TV shows, so each mood lists
// both; several genres are OR-ed (TMDB's "|" separator).
export const MOOD_COLLECTIONS: MoodCollection[] = [
  { id: "action", labelKey: "home.moods.action", movieGenres: [28, 12], tvGenres: [10759] },
  { id: "comedy", labelKey: "home.moods.comedy", movieGenres: [35], tvGenres: [35] },
  { id: "scifi", labelKey: "home.moods.scifi", movieGenres: [878, 14], tvGenres: [10765] },
  { id: "crime", labelKey: "home.moods.crime", movieGenres: [80, 9648, 53], tvGenres: [80, 9648] },
  { id: "romance", labelKey: "home.moods.romance", movieGenres: [10749], tvGenres: [] },
  { id: "horror", labelKey: "home.moods.horror", movieGenres: [27], tvGenres: [] },
  { id: "animation", labelKey: "home.moods.animation", movieGenres: [16, 10751], tvGenres: [16] },
  { id: "documentary", labelKey: "home.moods.documentary", movieGenres: [99], tvGenres: [99] },
];

const SHELF_TTL = 10 * 60 * 1000;
const shelfCache = new Map<string, { ts: number; items: RecommendationItem[] }>();
const shelfRequests = new Map<string, Promise<RecommendationItem[]>>();

function cachedShelf(key: string, load: () => Promise<RecommendationItem[]>): Promise<RecommendationItem[]> {
  const hit = shelfCache.get(key);
  if (hit && Date.now() - hit.ts < SHELF_TTL) return Promise.resolve(hit.items);
  const pending = shelfRequests.get(key);
  if (pending) return pending;

  const request = load()
    .then((items) => {
      if (items.length) {
        shelfCache.set(key, { ts: Date.now(), items });
        if (shelfCache.size > 40) shelfCache.delete(shelfCache.keys().next().value as string);
      }
      return items;
    })
    .finally(() => {
      shelfRequests.delete(key);
    });

  shelfRequests.set(key, request);
  return request;
}

async function fetchTitles(path: string, params: Record<string, string | number>, kind: "movie" | "tv"): Promise<TasteTitle[]> {
  const data = await getTmdbList(path, params);
  return (data.results || [])
    .map((item) => tmdbSearchResultToTasteTitle(item, kind))
    .filter((title): title is TasteTitle => title !== null && Boolean(title.poster));
}

async function scoreAndMap(titles: TasteTitle[], ratings: Record<string, TasteRatingsInput>): Promise<RecommendationItem[]> {
  if (titles.length === 0) return [];
  const scores = await scoreTitlesForTaste(titles, ratings);
  return titles.map((title) => ({
    title,
    media: toMediaItem(title),
    matchPct: scores.get(title.key) ?? 0,
  }));
}

/** The 10 most talked-about titles today, movies and shows together. */
export function loadTopTenToday(ratings: Record<string, TasteRatingsInput>): Promise<RecommendationItem[]> {
  return cachedShelf(`top10:${ratingsSignature(ratings)}`, async () => {
    const data = await getTmdbList("/trending/all/day", { page: 1 });
    const titles: TasteTitle[] = [];
    const seen = new Set<string>();
    (data.results || []).forEach((item) => {
      if (titles.length >= 10) return;
      const mediaType = item.media_type;
      if (mediaType !== TMDBContentTypes.MOVIE && mediaType !== TMDBContentTypes.TV) return;
      const title = tmdbSearchResultToTasteTitle(item, mediaType === TMDBContentTypes.TV ? "tv" : "movie");
      if (!title || !title.poster || seen.has(title.key)) return;
      seen.add(title.key);
      titles.push(title);
    });
    return scoreAndMap(titles, ratings);
  });
}

/** "More like this" picks for something the user watched or loved. */
export function loadBecauseYouWatched(seed: WatchSeed, ratings: Record<string, TasteRatingsInput>): Promise<RecommendationItem[]> {
  const kind = seed.type === "show" ? "tv" : "movie";
  return cachedShelf(`because:${seed.type}:${seed.id}:${ratingsSignature(ratings)}`, async () => {
    if (!/^\d+$/.test(seed.id)) return [];
    const titles = await fetchTitles(`/${kind}/${seed.id}/recommendations`, { page: 1 }, kind);
    const filtered = titles.filter((title) => title.key !== `${seed.type}:${seed.id}`);
    return scoreAndMap(filtered.slice(0, 12), ratings);
  });
}

/** A curated mood row: popular titles in one or more genres, movies and shows mixed. */
export function loadMoodShelf(mood: MoodCollection, ratings: Record<string, TasteRatingsInput>): Promise<RecommendationItem[]> {
  return cachedShelf(`mood:${mood.id}:${ratingsSignature(ratings)}`, async () => {
    const requests: Promise<TasteTitle[]>[] = [];
    if (mood.movieGenres.length > 0) {
      requests.push(
        fetchTitles(
          "/discover/movie",
          {
            with_genres: mood.movieGenres.join("|"),
            sort_by: "popularity.desc",
            "vote_count.gte": 150,
            include_adult: "false",
            page: 1,
          },
          "movie",
        ),
      );
    }
    if (mood.tvGenres.length > 0) {
      requests.push(
        fetchTitles(
          "/discover/tv",
          {
            with_genres: mood.tvGenres.join("|"),
            sort_by: "popularity.desc",
            "vote_count.gte": 80,
            include_adult: "false",
            page: 1,
          },
          "tv",
        ),
      );
    }
    const settled = await Promise.allSettled(requests);
    const merged = new Map<string, TasteTitle>();
    settled.forEach((result) => {
      if (result.status !== "fulfilled") return;
      result.value.forEach((title) => {
        if (!merged.has(title.key)) merged.set(title.key, title);
      });
    });
    const titles = [...merged.values()]
      .sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))
      .slice(0, 14);
    return scoreAndMap(titles, ratings);
  });
}
