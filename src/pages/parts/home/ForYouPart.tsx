import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { loadRecommendationFeed } from "@/backend/recommendation/feed";
import { RecommendationFeed } from "@/backend/recommendation/types";
import { Icon, Icons } from "@/components/Icon";
import { MediaRow } from "@/components/media/MediaRow";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useProgressStore } from "@/stores/progress";
import { useTasteStore } from "@/stores/taste";

export function ForYouPart() {
  const { t } = useTranslation();
  const ratings = useTasteStore((s) => s.ratings);
  const progressItems = useProgressStore((s) => s.items);
  const bookmarks = useBookmarkStore((s) => s.bookmarks);
  const [feed, setFeed] = useState<RecommendationFeed | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  // Picks that are already in "Continue Watching" or the bookmarks don't need
  // to be recommended again.
  const excludeKeys = useMemo(() => {
    const keys = new Set<string>();
    Object.entries(progressItems).forEach(([id, item]) => {
      keys.add(`${item.type === "show" ? "show" : "movie"}:${id}`);
    });
    Object.entries(bookmarks).forEach(([id, item]) => {
      keys.add(`${item.type === "show" ? "show" : "movie"}:${id}`);
    });
    return keys;
  }, [progressItems, bookmarks]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadRecommendationFeed(ratings, excludeKeys)
      .then((next) => {
        if (cancelled) return;
        setFeed(next);
        setFailed(false);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ratings, excludeKeys]);

  if (failed && !feed) return null;
  if (feed && !feed.forYou.length && !feed.topMovies.length && !feed.topShows.length) return null;

  const ratedCount = Object.keys(ratings).length;

  return (
    <div className="mt-12 space-y-10 sm:space-y-12">
      <div>
        {feed ? (
          feed.forYou.length ? (
            <MediaRow
              title={t("home.forYou.title")}
              icon={Icons.STAR}
              items={feed.forYou}
              subtitle={ratedCount < 1 ? t("home.forYou.hint") : undefined}
            />
          ) : null
        ) : loading ? (
          <>
            <div className="mb-5 flex items-center font-bold uppercase text-type-link">
              <span className="mr-2 text-xl">
                <Icon icon={Icons.STAR} />
              </span>
              {t("home.forYou.title")}
            </div>
            <p className="text-sm text-type-secondary">{t("home.forYou.loading")}</p>
          </>
        ) : null}
      </div>

      {feed && feed.topMovies.length ? <MediaRow title={t("home.forYou.topMovies")} icon={Icons.FILM} items={feed.topMovies} /> : null}

      {feed && feed.topShows.length ? <MediaRow title={t("home.forYou.topShows")} icon={Icons.RISING_STAR} items={feed.topShows} /> : null}
    </div>
  );
}
