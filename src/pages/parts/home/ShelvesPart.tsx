import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { loadBecauseYouWatched, loadMoodShelf, loadTopTenToday, MOOD_COLLECTIONS, WatchSeed } from "@/backend/recommendation/shelves";
import { Icons } from "@/components/Icon";
import { LazyMediaRow } from "@/components/media/LazyMediaRow";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useProgressStore } from "@/stores/progress";
import { useTasteStore } from "@/stores/taste";

const ROW = "sm:mt-12 mt-10";

// Top 10 today plus a "Because you watched ..." row for the latest things the
// user started or loved.
export function TopShelvesPart() {
  const { t } = useTranslation();
  const ratings = useTasteStore((s) => s.ratings);
  const progressItems = useProgressStore((s) => s.items);
  const bookmarks = useBookmarkStore((s) => s.bookmarks);

  const seeds = useMemo(() => {
    const list: WatchSeed[] = [];
    const used = new Set<string>();
    const add = (type: "movie" | "show", id: string, title: string) => {
      const key = `${type}:${id}`;
      if (list.length >= 2 || used.has(key) || !/^\d+$/.test(id) || !title) return;
      used.add(key);
      list.push({ type, id, title });
    };

    // What the user is watching right now comes first, then the titles they loved.
    Object.entries(progressItems)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .forEach(([id, item]) => add(item.type, id, item.title));
    Object.entries(ratings)
      .filter(([, entry]) => entry.stars >= 4)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .forEach(([key, entry]) => add(entry.type, key.includes(":") ? key.split(":")[1] : key, entry.title));

    return list;
  }, [progressItems, ratings]);

  // Anything already in the library does not need to be recommended back.
  const excludedKeys = useMemo(() => {
    const keys = new Set<string>();
    Object.entries(progressItems).forEach(([id, item]) => keys.add(`${item.type}:${id}`));
    Object.keys(bookmarks).forEach((id) => keys.add(`${bookmarks[id].type}:${id}`));
    Object.keys(ratings).forEach((key) => keys.add(key));
    seeds.forEach((seed) => keys.add(`${seed.type}:${seed.id}`));
    return keys;
  }, [bookmarks, progressItems, ratings, seeds]);

  const topTenLoad = useMemo(() => () => loadTopTenToday(ratings), [ratings]);

  const becauseRows = useMemo(
    () =>
      seeds.map((seed) => ({
        key: `because:${seed.type}:${seed.id}`,
        title: t("home.shelves.because", { title: seed.title }),
        load: () =>
          loadBecauseYouWatched(seed, ratings).then((items) =>
            items.filter((item) => !excludedKeys.has(item.title.key)),
          ),
      })),
    [excludedKeys, ratings, seeds, t],
  );

  return (
    <div className={ROW}>
      <div className="space-y-10 sm:space-y-12">
        <LazyMediaRow title={t("home.shelves.topTen")} icon={Icons.RISING_STAR} ranked load={topTenLoad} />
        {becauseRows.map((row) => (
          <LazyMediaRow key={row.key} title={row.title} icon={Icons.STAR} load={row.load} />
        ))}
      </div>
    </div>
  );
}

// Mood collections: a row of popular titles for each vibe.
export function MoodShelvesPart() {
  const { t } = useTranslation();
  const ratings = useTasteStore((s) => s.ratings);

  const rows = useMemo(
    () =>
      MOOD_COLLECTIONS.map((mood) => ({
        key: mood.id,
        title: t(mood.labelKey),
        load: () => loadMoodShelf(mood, ratings),
      })),
    [ratings, t],
  );

  return (
    <div className={ROW}>
      <div className="space-y-10 sm:space-y-12">
        {rows.map((row) => (
          <LazyMediaRow key={row.key} title={row.title} load={row.load} />
        ))}
      </div>
    </div>
  );
}
