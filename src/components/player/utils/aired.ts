const hasAiredCache: { [key: string]: boolean } = {};

/**
 * Whether an episode has aired yet. A missing or unreadable date means TMDB has
 * no air date for it (unreleased episode), which is not "aired".
 */
export function hasAired(date: string | null | undefined) {
  if (!date) return false;
  if (date in hasAiredCache) return hasAiredCache[date];
  const airDate = new Date(date);
  if (Number.isNaN(airDate.getTime())) return false;

  hasAiredCache[date] = airDate < new Date();
  return hasAiredCache[date];
}
