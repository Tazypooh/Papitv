import { MediaItem } from "@/utils/mediaTypes";

import { getMetaFromId } from "./getmeta";
import { formatTMDBMetaToMediaItem, formatTMDBSearchResult, mediaItemTypeToMediaType, multiSearch } from "./tmdb";
import { MWQuery } from "./types/mw";

const cache = new Map<string, { results: MediaItem[]; expiresAt: number }>();

export async function searchForMedia(query: MWQuery, signal?: AbortSignal): Promise<MediaItem[]> {
  const normalizedQuery = query.searchQuery.trim().toLocaleLowerCase();
  const cached = cache.get(normalizedQuery);
  if (cached && cached.expiresAt > Date.now()) return cached.results;
  if (cached) cache.delete(normalizedQuery);
  if (signal?.aborted) throw new DOMException("Search cancelled", "AbortError");

  const data = await multiSearch(query.searchQuery, signal);
  if (signal?.aborted) throw new DOMException("Search cancelled", "AbortError");
  const results = data.map((v) => {
    const formattedResult = formatTMDBSearchResult(v, v.media_type);
    return formatTMDBMetaToMediaItem(formattedResult);
  });

  const movieWithPosters = results.filter((movie) => movie.poster);
  const movieWithoutPosters = results.filter((movie) => !movie.poster);
  const sortedResults = movieWithPosters.concat(movieWithoutPosters);

  // cache results for 1 hour
  cache.set(normalizedQuery, { results: sortedResults, expiresAt: Date.now() + 3600_000 });
  return sortedResults;
}

export function preloadSearchResults(results: MediaItem[]): void {
  const warm = () => {
    results.slice(0, 4).forEach((media) => {
      getMetaFromId(mediaItemTypeToMediaType(media.type), media.id).catch(() => undefined);
    });
  };

  if (typeof window !== "undefined" && "requestIdleCallback" in window) {
    window.requestIdleCallback(warm, { timeout: 1200 });
  } else {
    setTimeout(warm, 250);
  }
}
