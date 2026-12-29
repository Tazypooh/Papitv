import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { loadRecommendationFeed } from "@/backend/recommendation/feed";
import { RecommendationFeed } from "@/backend/recommendation/types";
import { Icons } from "@/components/Icon";
import { SectionHeading } from "@/components/layout/SectionHeading";
import { MediaGrid } from "@/components/media/MediaGrid";
import { WatchedMediaCard } from "@/components/media/WatchedMediaCard";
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
    <div className="mt-12 space-y-12">
      <div>
        <SectionHeading title={t("home.forYou.title")} icon={Icons.STAR} />
        {ratedCount < 1 ? <p className="mb-5 text-sm text-type-secondary">{t("home.forYou.hint")}</p> : null}
        {feed ? (
          feed.forYou.length ? (
            <MediaGrid>
              {feed.forYou.map((item) => (
                <WatchedMediaCard key={`${item.media.type}:${item.media.id}`} media={item.media} matchPct={item.matchPct} />
              ))}
            </MediaGrid>
          ) : null
        ) : loading ? (
          <p className="text-sm text-type-secondary">{t("home.forYou.loading")}</p>
        ) : null}
      </div>

      {feed && feed.topMovies.length ? (
        <div>
          <SectionHeading title={t("home.forYou.topMovies")} icon={Icons.FILM} />
          <MediaGrid>
            {feed.topMovies.map((item) => (
              <WatchedMediaCard key={`${item.media.type}:${item.media.id}`} media={item.media} matchPct={item.matchPct} />
            ))}
          </MediaGrid>
        </div>
      ) : null}

      {feed && feed.topShows.length ? (
        <div>
          <SectionHeading title={t("home.forYou.topShows")} icon={Icons.RISING_STAR} />
          <MediaGrid>
            {feed.topShows.map((item) => (
              <WatchedMediaCard key={`${item.media.type}:${item.media.id}`} media={item.media} matchPct={item.matchPct} />
            ))}
          </MediaGrid>
        </div>
      ) : null}
    </div>
  );
}
