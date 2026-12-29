import { useEffect, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useTranslation } from "react-i18next";

import { AdFreeOffer } from "@/components/ads/AdFreeOffer";
import { AdSlot } from "@/components/ads/AdSlot";
import { WideContainer } from "@/components/layout/WideContainer";
import { LazyMount } from "@/components/utils/LazyMount";
import { useDebounce } from "@/hooks/useDebounce";
import { useSearchQuery } from "@/hooks/useSearchQuery";
import { HomeLayout } from "@/pages/layouts/HomeLayout";
import { BookmarksPart } from "@/pages/parts/home/BookmarksPart";
import { ForYouPart } from "@/pages/parts/home/ForYouPart";
import { HeroPart } from "@/pages/parts/home/HeroPart";
import { HeroTrailerBackground } from "@/pages/parts/home/HeroTrailerBackground";
import { MoodShelvesPart, TopShelvesPart } from "@/pages/parts/home/ShelvesPart";
import { WatchPartyPart } from "@/pages/parts/home/WatchPartyPart";
import { WatchingPart } from "@/pages/parts/home/WatchingPart";
import { SearchListPart } from "@/pages/parts/search/SearchListPart";
import { SearchLoadingPart } from "@/pages/parts/search/SearchLoadingPart";

function useSearch(search: string) {
  const [searching, setSearching] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);

  const debouncedSearch = useDebounce<string>(search, 500);
  useEffect(() => {
    setSearching(search !== "");
    setLoading(search !== "");
  }, [search]);
  useEffect(() => {
    setLoading(false);
  }, [debouncedSearch]);

  return {
    loading,
    searching,
  };
}

export function HomePage() {
  const { t } = useTranslation();
  const [showBg, setShowBg] = useState<boolean>(false);
  const searchParams = useSearchQuery();

  useEffect(() => {
    ["https://api.themoviedb.org", "https://api.tmdb.org", "https://image.tmdb.org"].forEach((href) => {
      if (document.head.querySelector(`link[rel=\"preconnect\"][href=\"${href}\"]`)) return;
      const link = document.createElement("link");
      link.rel = "preconnect";
      link.href = href;
      link.crossOrigin = "anonymous";
      document.head.appendChild(link);
    });
  }, []);
  const [search] = searchParams;
  const s = useSearch(search);

  return (
    <HomeLayout showBg={showBg}>
      <div className="relative mb-16 sm:mb-24">
        <Helmet>
          <title>{t("global.name")}</title>
        </Helmet>
        <HeroTrailerBackground />
        <div className="relative z-10">
          <HeroPart searchParams={searchParams} setIsSticky={setShowBg} />
        </div>
      </div>
      <WideContainer>
        {s.loading ? (
          <SearchLoadingPart />
        ) : s.searching ? (
          <SearchListPart searchQuery={search} />
        ) : (
          <>
            <WatchPartyPart />
            <WatchingPart />
            <BookmarksPart />
            <AdFreeOffer className="mt-10 sm:mt-12" />
            <AdSlot name="home-top" className="mt-6 sm:mt-8" />
            <TopShelvesPart />
            <LazyMount>
              <ForYouPart />
            </LazyMount>
            <AdSlot name="home-feed" className="mt-10 sm:mt-12" />
            <LazyMount>
              <MoodShelvesPart />
            </LazyMount>
          </>
        )}
      </WideContainer>
    </HomeLayout>
  );
}
