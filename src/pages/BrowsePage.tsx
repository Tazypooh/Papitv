import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  loadBrowseGenres,
  loadBrowsePage,
  loadBrowseProviders,
  BrowseCategory,
  BrowseGenre,
  BrowseProvider,
  BrowseType,
} from "@/backend/recommendation/browse";
import { RecommendationItem } from "@/backend/recommendation/types";
import { Button } from "@/components/buttons/Button";
import { Icon, Icons } from "@/components/Icon";
import { Loading } from "@/components/layout/Loading";
import { WideContainer } from "@/components/layout/WideContainer";
import { LazyMediaRow } from "@/components/media/LazyMediaRow";
import { MediaRow } from "@/components/media/MediaRow";
import { PageTitle } from "@/pages/parts/util/PageTitle";
import { useTasteStore } from "@/stores/taste";

import { SubPageLayout } from "./layouts/SubPageLayout";

const CHIP_BASE = "tabbable rounded-full border px-4 py-2 text-sm font-medium transition-colors duration-100";
const CHIP_ACTIVE = "border-buttons-purple bg-buttons-purple text-white";
const CHIP_IDLE = "border-utils-divider text-type-secondary hover:border-type-secondary hover:text-white";

const TYPE_BUTTON_BASE = "tabbable flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors duration-100";

const CATEGORY_ICONS: Record<BrowseCategory, Icons> = {
  trending: Icons.RISING_STAR,
  top: Icons.STAR,
  popular: Icons.FILM,
  now: Icons.CLAPPER_BOARD,
  gems: Icons.WAND,
  classics: Icons.CLOCK,
  anime: Icons.DRAGON,
};

export function BrowsePage() {
  const { t } = useTranslation();
  const ratings = useTasteStore((s) => s.ratings);

  const [type, setType] = useState<BrowseType>("movie");
  // null is the "Explore" view: one row per category instead of a single list.
  const [category, setCategory] = useState<BrowseCategory | null>(null);
  const [genre, setGenre] = useState<BrowseGenre | null>(null);
  const [genres, setGenres] = useState<BrowseGenre[]>([]);
  const [provider, setProvider] = useState<BrowseProvider | null>(null);
  const [providers, setProviders] = useState<BrowseProvider[]>([]);

  const [items, setItems] = useState<RecommendationItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  // Genre list for the chosen type (movies and TV have different sets).
  useEffect(() => {
    let cancelled = false;
    setGenres([]);
    loadBrowseGenres(type)
      .then((list) => {
        if (!cancelled) setGenres(list);
      })
      .catch(() => {
        if (!cancelled) setGenres([]);
      });
    return () => {
      cancelled = true;
    };
  }, [type]);

  // Streaming services for the chosen type.
  useEffect(() => {
    let cancelled = false;
    setProviders([]);
    loadBrowseProviders(type)
      .then((list) => {
        if (!cancelled) setProviders(list);
      })
      .catch(() => {
        if (!cancelled) setProviders([]);
      });
    return () => {
      cancelled = true;
    };
  }, [type]);

  // First page of the chosen category. Explore rows load themselves lazily.
  useEffect(() => {
    if (!category) {
      setItems([]);
      setPage(1);
      setTotalPages(1);
      setLoading(false);
      setFailed(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setItems([]);
    setPage(1);
    setTotalPages(1);
    loadBrowsePage({ type, category, genreId: genre?.id ?? null, providerId: provider?.id ?? null, page: 1, ratings })
      .then((result) => {
        if (cancelled) return;
        setItems(result.items);
        setPage(result.page);
        setTotalPages(result.totalPages);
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
  }, [type, category, genre?.id, provider?.id, ratings, reloadTick]);

  const chooseType = useCallback(
    (next: BrowseType) => {
      if (next === type) return;
      setType(next);
      setGenre(null);
      setProvider(null);
      setCategory((current) => (current === "now" ? null : current));
    },
    [type],
  );

  const chooseCategory = useCallback((next: BrowseCategory | null) => {
    // Keep the chosen genre: categories and genres narrow the list together.
    setCategory(next);
  }, []);

  const toggleGenre = useCallback((next: BrowseGenre) => {
    setGenre((current) => (current?.id === next.id ? null : next));
  }, []);

  const toggleProvider = useCallback((next: BrowseProvider) => {
    setProvider((current) => (current?.id === next.id ? null : next));
  }, []);

  const loadMore = useCallback(async () => {
    if (!category || loading || loadingMore || page >= totalPages) return;
    setLoadingMore(true);
    try {
      const result = await loadBrowsePage({
        type,
        category,
        genreId: genre?.id ?? null,
        providerId: provider?.id ?? null,
        page: page + 1,
        ratings,
      });
      setItems((previous) => {
        const seen = new Set(previous.map((item) => item.title.key));
        return [...previous, ...result.items.filter((item) => !seen.has(item.title.key))];
      });
      setPage(result.page);
      setTotalPages(result.totalPages);
    } catch {
      // keep what is already on screen
    } finally {
      setLoadingMore(false);
    }
  }, [category, genre?.id, loading, loadingMore, page, provider?.id, ratings, totalPages, type]);

  const categoryLabels = useMemo(
    () =>
      [
        { id: "trending" as BrowseCategory, label: t("browse.categories.trending") },
        { id: "top" as BrowseCategory, label: t("browse.categories.top") },
        { id: "popular" as BrowseCategory, label: t("browse.categories.popular") },
        { id: "now" as BrowseCategory, label: type === "show" ? t("browse.categories.nowTv") : t("browse.categories.nowMovie") },
        { id: "gems" as BrowseCategory, label: t("browse.categories.gems") },
        { id: "classics" as BrowseCategory, label: t("browse.categories.classics") },
        { id: "anime" as BrowseCategory, label: t("browse.categories.anime") },
      ],
    [t, type],
  );

  // Explore mode: one lazy row per category, all narrowed by the chosen genre
  // and streaming service.
  const exploreRows = useMemo(
    () =>
      categoryLabels.map((entry) => ({
        id: entry.id,
        label: entry.label,
        icon: CATEGORY_ICONS[entry.id],
        load: () =>
          loadBrowsePage({
            type,
            category: entry.id,
            genreId: genre?.id ?? null,
            providerId: provider?.id ?? null,
            page: 1,
            ratings,
          }).then((result) => result.items.slice(0, 16)),
      })),
    [categoryLabels, genre?.id, provider?.id, ratings, type],
  );

  const activeCategory = category ? categoryLabels.find((entry) => entry.id === category) ?? null : null;

  return (
    <SubPageLayout>
      <PageTitle subpage k="global.pages.browse" />
      <WideContainer>
        <h1 className="mb-3 text-3xl font-bold text-white sm:text-4xl">{t("browse.title")}</h1>
        <p className="mb-10 max-w-[640px] text-type-secondary">{t("browse.subtitle")}</p>

        {/* Movies / TV shows */}
        <div className="mb-8 inline-flex rounded-xl border border-settings-card-border bg-settings-card-background bg-opacity-[0.15] p-1">
          <button
            type="button"
            onClick={() => chooseType("movie")}
            className={`${TYPE_BUTTON_BASE} ${type === "movie" ? "bg-buttons-purple text-white" : "text-type-secondary hover:text-white"}`}>
            <Icon className="text-base" icon={Icons.FILM} />
            {t("browse.types.movie")}
          </button>
          <button
            type="button"
            onClick={() => chooseType("show")}
            className={`${TYPE_BUTTON_BASE} ${type === "show" ? "bg-buttons-purple text-white" : "text-type-secondary hover:text-white"}`}>
            <Icon className="text-base" icon={Icons.CLAPPER_BOARD} />
            {t("browse.types.show")}
          </button>
        </div>

        {/* Explore (rows per category) / one category at a time */}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => chooseCategory(null)}
            className={`${CHIP_BASE} ${category === null ? CHIP_ACTIVE : CHIP_IDLE}`}>
            {t("browse.categories.explore")}
          </button>
          {categoryLabels.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => chooseCategory(entry.id)}
              className={`${CHIP_BASE} ${category === entry.id ? CHIP_ACTIVE : CHIP_IDLE}`}>
              {entry.label}
            </button>
          ))}
        </div>

        {/* Streaming services - logos only, the name is in the tooltip/label */}
        {providers.length > 0 ? (
          <div className="mt-6">
            <p className="mb-3 text-xs font-bold uppercase tracking-wide text-type-secondary">
              {t("browse.providersTitle")}
              <span className="ml-2 font-medium normal-case tracking-normal text-type-secondary opacity-70">{t("browse.providersHint")}</span>
            </p>
            <div className="-mx-1 flex gap-2.5 overflow-x-auto px-1 pb-1.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
              {providers.map((entry) => {
                const active = provider?.id === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => toggleProvider(entry)}
                    aria-label={entry.name}
                    aria-pressed={active}
                    title={entry.name}
                    className={`tabbable group relative h-12 w-12 shrink-0 overflow-hidden rounded-xl border bg-background-secondary transition-all duration-150 sm:h-14 sm:w-14 ${
                      active ? "border-buttons-purple ring-2 ring-buttons-purple/70" : "border-utils-divider hover:border-type-secondary hover:brightness-110"
                    }`}>
                    {entry.logo ? (
                      <img src={entry.logo} alt="" className="h-full w-full object-contain" loading="lazy" />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center px-1 text-center text-[9px] font-bold uppercase leading-tight text-type-secondary">
                        {entry.name.slice(0, 8)}
                      </span>
                    )}
                    {active ? (
                      <span className="pointer-events-none absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-buttons-purple text-[8px] text-white shadow">
                        <Icon icon={Icons.CHECKMARK} />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Genres */}
        {genres.length > 0 ? (
          <div className="mt-6">
            <p className="mb-3 text-xs font-bold uppercase tracking-wide text-type-secondary">
              {t("browse.genresTitle")}
              <span className="ml-2 font-medium normal-case tracking-normal text-type-secondary opacity-70">{t("browse.genresHint")}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {genres.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => toggleGenre(entry)}
                  className={`${CHIP_BASE} ${genre?.id === entry.id ? CHIP_ACTIVE : CHIP_IDLE}`}>
                  {entry.name}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {category === null ? (
          <div className="mt-10 space-y-10 sm:space-y-12">
            {exploreRows.map((row) => (
              <LazyMediaRow key={row.id} title={row.label} icon={row.icon} load={row.load} />
            ))}
          </div>
        ) : (
          <div className="mt-10">
            {loading ? (
              <div className="flex justify-center py-16">
                <Loading text={t("browse.loading")} />
              </div>
            ) : failed ? (
              <div className="flex flex-col items-center gap-4 py-16 text-center text-type-secondary">
                <p>{t("browse.failed")}</p>
                <Button theme="secondary" onClick={() => setReloadTick((value) => value + 1)}>
                  {t("browse.retry")}
                </Button>
              </div>
            ) : items.length === 0 ? (
              <p className="py-16 text-center text-type-secondary">{t("browse.empty")}</p>
            ) : (
              <>
                <MediaRow
                  title={activeCategory?.label ?? t("browse.title")}
                  icon={activeCategory ? CATEGORY_ICONS[activeCategory.id] : undefined}
                  items={items}
                />
                {page < totalPages ? (
                  <div className="mt-8 flex justify-center">
                    <Button theme="purple" onClick={() => void loadMore()} loading={loadingMore} padding="px-8 py-3">
                      {t("browse.loadMore")}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        )}
      </WideContainer>
    </SubPageLayout>
  );
}
