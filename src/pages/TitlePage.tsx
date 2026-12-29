import { Helmet } from "react-helmet-async";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router-dom";

import { loadTitleMatch, scoreTitlesForTaste, tmdbSearchResultToTasteTitle, toMediaItem } from "@/backend/recommendation/feed";
import { decodeTMDBId, getEpisodeImage, getEpisodes, getMediaDetails, getTmdbList, mediaTypeToTMDB } from "@/backend/metadata/tmdb";
import { MWMediaType } from "@/backend/metadata/types/mw";
import { TMDBCastMember, TMDBEpisodeShort, TMDBMovieData, TMDBShowData } from "@/backend/metadata/types/tmdb";
import { AdSlot } from "@/components/ads/AdSlot";
import { Icon, Icons } from "@/components/Icon";
import { Loading } from "@/components/layout/Loading";
import { SectionHeading } from "@/components/layout/SectionHeading";
import { WideContainer } from "@/components/layout/WideContainer";
import { MediaRow } from "@/components/media/MediaRow";
import { hasAired } from "@/components/player/utils/aired";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useProgressStore } from "@/stores/progress";
import { shouldShowProgress } from "@/stores/progress/utils";
import { tasteKeyFor, useTasteStore } from "@/stores/taste";
import { MediaItem } from "@/utils/mediaTypes";

import { SubPageLayout } from "./layouts/SubPageLayout";

const CHIP_BASE = "tabbable rounded-full border px-4 py-2 text-sm font-medium transition-colors duration-100";
const CHIP_ACTIVE = "border-buttons-purple bg-buttons-purple text-white";
const CHIP_IDLE = "border-utils-divider text-type-secondary hover:border-type-secondary hover:text-white";

function posterUrl(path: string | null | undefined, size: "w342" | "w500" = "w500"): string | undefined {
  return path ? `https://image.tmdb.org/t/p/${size}/${path.replace(/^\/+/, "")}` : undefined;
}

function backdropUrl(path: string | null | undefined): string | undefined {
  return path ? `https://image.tmdb.org/t/p/w1280/${path.replace(/^\/+/, "")}` : undefined;
}

function profileUrl(path: string | null | undefined): string | undefined {
  return path ? `https://image.tmdb.org/t/p/w185/${path.replace(/^\/+/, "")}` : undefined;
}

function castCharacter(member: TMDBCastMember): string {
  const roleCharacter = member.roles?.map((role) => role.character).find((character) => !!character);
  return member.character || roleCharacter || "";
}

export function TitlePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { media } = useParams<{ media: string }>();

  const decoded = useMemo(() => (media ? decodeTMDBId(media) : null), [media]);
  const tmdbId = decoded?.id ?? "";
  const mwType = decoded?.type ?? null;
  const isShow = mwType === MWMediaType.SERIES;
  const mediaPath = `/media/${encodeURIComponent(media ?? "")}`;

  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [details, setDetails] = useState<TMDBMovieData | TMDBShowData | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    if (!tmdbId || !mwType) {
      setDetails(null);
      setStatus("error");
      return;
    }
    let cancelled = false;
    setStatus("loading");
    setDetails(null);
    getMediaDetails(tmdbId, mediaTypeToTMDB(mwType))
      .then((data) => {
        if (cancelled) return;
        setDetails(data as unknown as TMDBMovieData | TMDBShowData);
        setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [tmdbId, mwType, retryTick]);

  useEffect(() => {
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  }, [tmdbId]);

  const show = isShow && details ? (details as TMDBShowData) : null;
  const movie = !isShow && details ? (details as TMDBMovieData) : null;
  const title = show ? show.name : movie?.title ?? "";
  const releaseDate = show ? show.first_air_date : movie?.release_date ?? "";
  const year = releaseDate ? releaseDate.slice(0, 4) : "";
  const yearNumber = year ? Number(year) : undefined;
  const poster = posterUrl(show ? show.poster_path : movie?.poster_path);
  const backdrop = backdropUrl(show ? show.backdrop_path : movie?.backdrop_path);
  const overview = (show ? show.overview : movie?.overview) ?? "";
  const tagline = (show ? show.tagline : movie?.tagline) ?? "";
  const genres = (show ? show.genres : movie?.genres) ?? [];

  // Rating + personal match
  const ratings = useTasteStore((s) => s.ratings);
  const setRating = useTasteStore((s) => s.setRating);
  const removeRating = useTasteStore((s) => s.removeRating);
  const ratingKey = mwType && tmdbId ? tasteKeyFor(isShow ? "show" : "movie", tmdbId) : "";
  const stars = (ratingKey && ratings[ratingKey]?.stars) || 0;
  const [saved, setSaved] = useState(false);
  const [matchPct, setMatchPct] = useState<number | null>(null);
  const [matchLoading, setMatchLoading] = useState(false);

  useEffect(() => {
    setSaved(false);
  }, [ratingKey]);

  useEffect(() => {
    if (!tmdbId || !mwType || status !== "ready" || !title) {
      setMatchPct(null);
      setMatchLoading(false);
      return;
    }
    let cancelled = false;
    setMatchLoading(true);
    loadTitleMatch(
      {
        tmdbId,
        type: isShow ? "show" : "movie",
        title,
        year: yearNumber,
        poster,
      },
      ratings,
    )
      .then((pct) => {
        if (!cancelled) setMatchPct(pct);
      })
      .catch(() => {
        if (!cancelled) setMatchPct(null);
      })
      .finally(() => {
        if (!cancelled) setMatchLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tmdbId, mwType, isShow, status, title, yearNumber, poster, ratings]);

  const rate = (value: number) => {
    if (!ratingKey || !tmdbId || !mwType) return;
    if (value === 0) {
      removeRating(ratingKey);
    } else {
      setRating(ratingKey, value, {
        title,
        year: yearNumber,
        poster,
        type: isShow ? "show" : "movie",
      });
    }
    setSaved(true);
  };

  // Bookmark toggle
  const bookmarks = useBookmarkStore((s) => s.bookmarks);
  const addBookmark = useBookmarkStore((s) => s.addBookmark);
  const removeBookmark = useBookmarkStore((s) => s.removeBookmark);
  const isBookmarked = !!(tmdbId && bookmarks[tmdbId]);
  const toggleBookmark = () => {
    if (!tmdbId || !mwType) return;
    if (isBookmarked) {
      removeBookmark(tmdbId);
      return;
    }
    addBookmark({
      type: isShow ? "show" : "movie",
      title,
      tmdbId,
      releaseYear: yearNumber ?? 0,
      poster,
    });
  };

  // Progress (resume point)
  const progressItems = useProgressStore((s) => s.items);
  const progressItem = tmdbId ? progressItems[tmdbId] : undefined;
  const progress = useMemo(() => (progressItem ? shouldShowProgress(progressItem) : null), [progressItem]);

  // Seasons & episodes
  const seasons = useMemo(() => {
    if (!show) return [];
    const weight = (seasonNumber: number) => (seasonNumber === 0 ? Number.MAX_SAFE_INTEGER : seasonNumber);
    return [...(show.seasons ?? [])].sort((a, b) => weight(a.season_number) - weight(b.season_number));
  }, [show]);

  const resumeTarget = useMemo(() => {
    if (!isShow || !progress?.show || !progress.season || !progress.episode) return null;
    return {
      path: `${mediaPath}/${encodeURIComponent(progress.season.id)}/${encodeURIComponent(progress.episode.id)}`,
      season: progress.season.number,
      episode: progress.episode.number,
    };
  }, [isShow, progress, mediaPath]);

  const defaultSeasonNumber = useMemo(() => {
    if (!seasons.length) return null;
    const firstRegular = seasons.find((season) => season.season_number > 0) ?? seasons[0];
    return firstRegular?.season_number ?? null;
  }, [seasons]);

  const [selectedSeasonNumber, setSelectedSeasonNumber] = useState<number | null>(null);
  useEffect(() => {
    setSelectedSeasonNumber(null);
  }, [tmdbId]);
  const seasonNumber = selectedSeasonNumber ?? defaultSeasonNumber;

  const [seasonEpisodes, setSeasonEpisodes] = useState<Record<number, TMDBEpisodeShort[]>>({});
  const [episodeState, setEpisodeState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [episodeRetry, setEpisodeRetry] = useState(0);

  useEffect(() => {
    if (!isShow || !tmdbId || seasonNumber == null) return;
    const cached = seasonEpisodes[seasonNumber];
    if (cached) {
      setEpisodeState("ready");
      return;
    }
    let cancelled = false;
    setEpisodeState("loading");
    getEpisodes(tmdbId, seasonNumber)
      .then((list) => {
        if (cancelled) return;
        setSeasonEpisodes((previous) => ({
          ...previous,
          [seasonNumber]: [...list].sort((a, b) => a.episode_number - b.episode_number),
        }));
        setEpisodeState("ready");
      })
      .catch(() => {
        if (!cancelled) setEpisodeState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [isShow, tmdbId, seasonNumber, episodeRetry, seasonEpisodes]);

  const currentSeason = seasons.find((season) => season.season_number === seasonNumber) ?? null;
  const episodes = seasonNumber != null ? seasonEpisodes[seasonNumber] ?? [] : [];
  const airedEpisodes = episodes.filter((episode) => hasAired(episode.air_date));
  const firstEpisode = airedEpisodes[0];
  const seasonHasNoAired = episodes.length > 0 && airedEpisodes.length === 0;

  let watchPath = mediaPath;
  let watchLabel = t("title.watch");
  if (isShow) {
    if (resumeTarget) {
      watchPath = resumeTarget.path;
      watchLabel = t("title.resume", { season: resumeTarget.season, episode: resumeTarget.episode });
    } else if (currentSeason && firstEpisode) {
      watchPath = `${mediaPath}/${encodeURIComponent(String(currentSeason.id))}/${encodeURIComponent(String(firstEpisode.id))}`;
      watchLabel = t("title.watch");
    }
  }

  const cast = useMemo(() => {
    const list = isShow
      ? show?.aggregate_credits?.cast ?? show?.credits?.cast ?? []
      : movie?.credits?.cast ?? [];
    return list.slice(0, 12);
  }, [isShow, show, movie]);

  const directors = useMemo(() => {
    if (isShow || !movie?.credits?.crew) return [];
    return movie.credits.crew.filter((member) => member.job === "Director").map((member) => member.name).slice(0, 3);
  }, [isShow, movie]);

  const creators = useMemo(() => (show?.created_by ?? []).map((person) => person.name).slice(0, 3), [show]);

  const runtimeMinutes = movie ? movie.runtime : show?.episode_run_time?.[0] ?? null;
  let runtimeText: string | null = null;
  if (runtimeMinutes && runtimeMinutes > 0) {
    const runtimeHours = Math.floor(runtimeMinutes / 60);
    const runtimeRest = runtimeMinutes % 60;
    if (runtimeHours > 0) {
      runtimeText = runtimeRest > 0 ? t("title.runtimeHm", { hours: runtimeHours, minutes: runtimeRest }) : t("title.runtimeH", { hours: runtimeHours });
    } else {
      runtimeText = t("title.runtimeM", { minutes: runtimeRest });
    }
  }
  const voteAverage = details?.vote_average ? details.vote_average.toFixed(1) : null;
  const seasonCount = show?.number_of_seasons ?? seasons.filter((season) => season.season_number > 0).length;
  const episodeCount = show?.number_of_episodes;
  // Before a newly chosen season's request starts, there is no data for it yet:
  // treat that as loading instead of flashing "no episodes".
  const episodeLoading = episodeState === "loading" || (seasonNumber != null && !seasonEpisodes[seasonNumber] && episodeState !== "error");

  const goBack = () => {
    if (typeof window !== "undefined" && window.history.length > 1) navigate(-1);
    else navigate("/");
  };

  // Recommendations based on the title on screen, each with a personal match %.
  const [recommendations, setRecommendations] = useState<{ media: MediaItem; matchPct: number }[]>([]);
  const [recommendationsLoading, setRecommendationsLoading] = useState(false);
  const [recommendationsRetry, setRecommendationsRetry] = useState(0);

  useEffect(() => {
    setRecommendations([]);
  }, [tmdbId]);

  useEffect(() => {
    if (!tmdbId || !mwType || status !== "ready") {
      setRecommendations([]);
      setRecommendationsLoading(false);
      return;
    }
    let cancelled = false;
    const kind = isShow ? "tv" : "movie";
    setRecommendationsLoading(true);
    getTmdbList(`/${kind}/${tmdbId}/recommendations`, { page: 1 })
      .then(async (data) => {
        if (cancelled) return;
        const titles = (data.results || [])
          .map((item) => tmdbSearchResultToTasteTitle(item, kind))
          .filter((title): title is NonNullable<typeof title> => !!title && !!title.poster && title.tmdbId !== tmdbId)
          .slice(0, 12);
        if (titles.length === 0) {
          setRecommendations([]);
          return;
        }
        const scores = await scoreTitlesForTaste(titles, ratings);
        if (cancelled) return;
        setRecommendations(titles.map((title) => ({ media: toMediaItem(title), matchPct: scores.get(title.key) ?? 0 })));
      })
      .catch(() => {
        if (!cancelled) setRecommendations([]);
      })
      .finally(() => {
        if (!cancelled) setRecommendationsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tmdbId, mwType, isShow, status, ratings, recommendationsRetry]);

  return (
    <SubPageLayout>
      <Helmet>
        <title>{title ? t("global.pages.pagetitle", { title }) : t("global.name")}</title>
      </Helmet>
      <WideContainer>
        <button
          type="button"
          onClick={goBack}
          className="tabbable mb-6 inline-flex items-center gap-2 rounded-full border border-utils-divider px-4 py-2 text-sm font-medium text-type-secondary transition-colors hover:border-type-secondary hover:text-white">
          <Icon icon={Icons.ARROW_LEFT} />
          {t("title.back")}
        </button>

        {status === "loading" ? (
          <div className="flex items-center justify-center py-20">
            <Loading text={t("title.loading")} />
          </div>
        ) : status === "error" || !details ? (
          <div className="flex flex-col items-center gap-4 py-20 text-center text-type-secondary">
            <p>{t("title.failed")}</p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setRetryTick((value) => value + 1)}
                className="tabbable rounded-lg bg-buttons-purple px-5 py-2.5 font-medium text-white hover:bg-buttons-purpleHover">
                {t("title.retry")}
              </button>
              <Link
                to="/"
                className="tabbable rounded-lg bg-buttons-cancel px-5 py-2.5 font-medium text-white hover:bg-buttons-cancelHover">
                {t("title.goHome")}
              </Link>
            </div>
          </div>
        ) : (
          <div className="pb-24">
            {/* Hero */}
            <div className="relative overflow-hidden rounded-2xl border border-utils-divider bg-background-secondary">
              {backdrop ? (
                <div className="absolute inset-0">
                  <div className="absolute inset-0 bg-cover bg-center" style={{ backgroundImage: `url(${backdrop})` }} />
                  <div className="absolute inset-0 bg-gradient-to-t from-background-main via-background-main/85 to-background-main/40" />
                </div>
              ) : null}

              <div className="relative flex flex-col gap-5 p-4 sm:flex-row sm:gap-8 sm:p-8">
                <div
                  className="mx-auto w-36 shrink-0 rounded-xl bg-mediaCard-hoverBackground bg-cover bg-center shadow-lg sm:mx-0 sm:w-48"
                  style={{ aspectRatio: "2 / 3", backgroundImage: poster ? `url(${poster})` : undefined }}
                />

                <div className="min-w-0 flex-1">
                  <h1 className="text-2xl font-bold leading-tight text-white sm:text-4xl">{title}</h1>

                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-type-secondary">
                    <span>{t(isShow ? "media.types.show" : "media.types.movie")}</span>
                    {year ? (
                      <>
                        <span className="opacity-50">•</span>
                        <span>{year}</span>
                      </>
                    ) : null}
                    {runtimeText ? (
                      <>
                        <span className="opacity-50">•</span>
                        <span>{runtimeText}</span>
                      </>
                    ) : null}
                    {isShow && seasonCount > 0 ? (
                      <>
                        <span className="opacity-50">•</span>
                        <span>{t("title.seasonsCount", { count: seasonCount })}</span>
                      </>
                    ) : null}
                    {isShow && episodeCount ? (
                      <>
                        <span className="opacity-50">•</span>
                        <span>{t("title.episodesCount", { count: episodeCount })}</span>
                      </>
                    ) : null}
                    {voteAverage ? (
                      <>
                        <span className="opacity-50">•</span>
                        <span className="inline-flex items-center gap-1 text-white">
                          <Icon icon={Icons.STAR} className="text-buttons-purple" />
                          {voteAverage}
                        </span>
                      </>
                    ) : null}
                  </div>

                  {genres.length > 0 ? (
                    <div className="mt-4 flex flex-wrap gap-2">
                      {genres.map((genre) => (
                        <span key={genre.id} className="rounded-full border border-utils-divider px-3 py-1 text-xs font-medium text-type-secondary">
                          {genre.name}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  {tagline ? <p className="mt-4 text-sm italic text-type-secondary">“{tagline}”</p> : null}

                  {creators.length > 0 ? (
                    <p className="mt-3 text-sm text-type-secondary">
                      <span className="font-semibold text-white">{t("title.creator")}:</span> {creators.join(", ")}
                    </p>
                  ) : null}
                  {directors.length > 0 ? (
                    <p className="mt-2 text-sm text-type-secondary">
                      <span className="font-semibold text-white">{t("title.director")}:</span> {directors.join(", ")}
                    </p>
                  ) : null}

                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    {seasonHasNoAired && !resumeTarget ? (
                      <span className="tabbable inline-flex items-center gap-2 rounded-lg border border-utils-divider px-6 py-3 font-semibold text-type-secondary">
                        <Icon icon={Icons.CLOCK} />
                        {t("title.notAired")}
                      </span>
                    ) : (
                      <Link
                        to={watchPath}
                        className="tabbable inline-flex items-center gap-2 rounded-lg bg-buttons-purple px-6 py-3 font-semibold text-white transition-[transform,background-color] duration-100 hover:bg-buttons-purpleHover active:scale-105">
                        <Icon icon={Icons.PLAY} />
                        {watchLabel}
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={toggleBookmark}
                      aria-pressed={isBookmarked}
                      className={`tabbable inline-flex items-center gap-2 rounded-lg border px-5 py-3 font-semibold transition-colors duration-100 ${
                        isBookmarked
                          ? "border-buttons-purple bg-buttons-purple/15 text-white"
                          : "border-utils-divider bg-background-secondary/60 text-white hover:border-type-secondary"
                      }`}>
                      <Icon
                        icon={isBookmarked ? Icons.BOOKMARK : Icons.BOOKMARK_OUTLINE}
                        className={isBookmarked ? "text-buttons-purple" : ""}
                      />
                      {isBookmarked ? t("title.bookmarked") : t("title.bookmark")}
                    </button>
                  </div>

                  {/* Rating */}
                  <div className="mt-6 rounded-xl border border-utils-divider bg-background-main/60 p-4 text-center">
                    <p className="text-sm font-semibold text-white">{t("player.rate.title")}</p>
                    <p className="mt-1 text-xs text-type-secondary">
                      {matchLoading
                        ? t("player.rate.matchLoading")
                        : matchPct !== null
                          ? t("player.rate.match", { percent: matchPct })
                          : t("player.rate.hint")}
                    </p>
                    <div className="mx-auto mt-3 w-full max-w-[300px]">
                      <div className="flex items-center justify-center gap-1">
                        {[1, 2, 3, 4, 5].map((value) => (
                          <button
                            key={value}
                            type="button"
                            title={t(`player.rate.meanings.${value}`)}
                            aria-label={`${t("player.rate.star", { count: value })} — ${t(`player.rate.meanings.${value}`)}`}
                            aria-pressed={stars === value}
                            onClick={() => rate(value)}
                            className="tabbable rounded-full p-1.5 transition-transform duration-100 hover:scale-110 active:scale-95">
                            <Icon
                              className={`text-3xl ${value <= stars ? "text-buttons-purple" : "text-type-secondary"}`}
                              icon={value <= stars ? Icons.STAR : Icons.STAR_OUTLINE}
                            />
                          </button>
                        ))}
                      </div>
                      <div className="mt-0.5 grid grid-cols-[repeat(5,minmax(0,1fr))] gap-0.5 text-center">
                        {[1, 2, 3, 4, 5].map((value) => (
                          <span
                            key={value}
                            className={`min-w-0 break-words px-0.5 text-[10px] leading-tight ${
                              value === stars ? "font-semibold text-white" : value < stars ? "text-buttons-purple" : "text-type-secondary"
                            }`}>
                            {t(`player.rate.meanings.${value}`)}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-col items-center gap-2">
                      <p className="text-xs text-type-secondary" role="status">
                        {saved
                          ? t("player.rate.saved")
                          : stars > 0
                            ? `${t("player.rate.score", { count: stars })} — ${t(`player.rate.meanings.${stars}`)}`
                            : t("player.rate.hint")}
                      </p>
                      {stars > 0 ? (
                        <button
                          type="button"
                          onClick={() => rate(0)}
                          className="tabbable rounded-lg bg-buttons-cancel px-3 py-1.5 text-xs font-medium text-white hover:bg-buttons-cancelHover">
                          {t("player.rate.remove")}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Overview */}
            {overview ? (
              <section className="mt-10">
                <h2 className="mb-3 text-xl font-bold text-white">{t("title.overview")}</h2>
                <p className="max-w-[820px] whitespace-pre-line leading-relaxed text-type-secondary">{overview}</p>
              </section>
            ) : null}

            {/* Cast */}
            {cast.length > 0 ? (
              <section className="mt-10">
                <h2 className="mb-4 text-xl font-bold text-white">{t("title.cast")}</h2>
                <div className="-mx-1 flex gap-4 overflow-x-auto px-1 pb-2">
                  {cast.map((member) => {
                    const photo = profileUrl(member.profile_path);
                    const character = castCharacter(member);
                    return (
                      <div key={`${member.id}-${character}`} className="w-28 shrink-0 text-center">
                        <div
                          className="mx-auto mb-2 flex h-24 w-24 items-center justify-center overflow-hidden rounded-full border border-utils-divider bg-mediaCard-hoverBackground bg-cover bg-center text-2xl text-type-secondary"
                          style={{ backgroundImage: photo ? `url(${photo})` : undefined }}>
                          {photo ? null : <Icon icon={Icons.USER} />}
                        </div>
                        <p className="line-clamp-2 text-sm font-semibold text-white">{member.name}</p>
                        {character ? <p className="line-clamp-2 text-xs text-type-secondary">{character}</p> : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {/* Seasons + episodes */}
            {isShow ? (
              <section className="mt-10">
                <h2 className="mb-4 text-xl font-bold text-white">{t("title.episodes")}</h2>

                {seasons.length > 0 ? (
                  <div className="-mx-1 mb-5 flex gap-2 overflow-x-auto px-1 pb-2">
                    {seasons.map((season) => {
                      const active = season.season_number === seasonNumber;
                      return (
                        <button
                          key={season.id}
                          type="button"
                          onClick={() => setSelectedSeasonNumber(season.season_number)}
                          className={`${CHIP_BASE} shrink-0 whitespace-nowrap ${active ? CHIP_ACTIVE : CHIP_IDLE}`}>
                          {season.name || t("title.season", { number: season.season_number })}
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {episodeLoading ? (
                  <div className="flex items-center justify-center py-10">
                    <Loading text={t("title.episodesLoading")} />
                  </div>
                ) : episodeState === "error" ? (
                  <div className="flex flex-col items-center gap-3 rounded-xl border border-utils-divider p-6 text-center text-type-secondary">
                    <p>{t("title.episodesFailed")}</p>
                    <button
                      type="button"
                      onClick={() => setEpisodeRetry((value) => value + 1)}
                      className="tabbable rounded-lg bg-buttons-purple px-4 py-2 text-sm font-medium text-white hover:bg-buttons-purpleHover">
                      {t("title.retry")}
                    </button>
                  </div>
                ) : episodes.length === 0 ? (
                  <p className="py-6 text-type-secondary">{t("title.noEpisodes")}</p>
                ) : (
                  <div className="flex flex-col gap-3">
                    {episodes.map((episode) => {
                      const seasonMeta = currentSeason;
                      if (!seasonMeta) return null;
                      const target = `${mediaPath}/${encodeURIComponent(String(seasonMeta.id))}/${encodeURIComponent(String(episode.id))}`;
                      // New seasons often have no still yet on TMDB; the show backdrop keeps the card from being blank.
                      const still = getEpisodeImage(episode.still_path) ?? backdrop;
                      const aired = hasAired(episode.air_date);
                      const episodeProgress = progressItem?.episodes?.[String(episode.id)];
                      const watchedPct =
                        episodeProgress && episodeProgress.progress.duration > 0
                          ? Math.min(100, Math.round((episodeProgress.progress.watched / episodeProgress.progress.duration) * 100))
                          : 0;
                      const isResumeEpisode = resumeTarget?.season === seasonMeta.season_number && resumeTarget?.episode === episode.episode_number;
                      const cardClass = `group flex gap-3 rounded-xl border border-utils-divider bg-background-secondary/40 p-3 sm:gap-4 ${
                        aired ? "tabbable transition-colors hover:border-buttons-purple/60 hover:bg-background-secondary" : "opacity-60"
                      }`;
                      const content = (
                        <>
                          <div
                            className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-lg bg-mediaCard-hoverBackground bg-cover bg-center sm:w-44"
                            style={{ backgroundImage: still ? `url(${still})` : undefined }}>
                            {isResumeEpisode ? (
                              <span className="absolute left-1.5 top-1.5 rounded bg-buttons-purple px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                                {t("title.resumeBadge")}
                              </span>
                            ) : !aired ? (
                              <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                                {t("title.notAired")}
                              </span>
                            ) : null}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-white sm:text-base">
                              <span className="mr-2 text-type-secondary">E{episode.episode_number}</span>
                              {episode.title}
                            </p>
                            {episode.overview ? (
                              <p className="mt-1 line-clamp-3 text-xs text-type-secondary sm:text-sm">{episode.overview}</p>
                            ) : null}
                            {watchedPct > 0 ? (
                              <div className="mt-2 h-1 w-full max-w-[220px] overflow-hidden rounded-full bg-white/10">
                                <div className="h-full rounded-full bg-buttons-purple" style={{ width: `${watchedPct}%` }} />
                              </div>
                            ) : null}
                          </div>
                        </>
                      );
                      return aired ? (
                        <Link key={episode.id} to={target} className={cardClass}>
                          {content}
                        </Link>
                      ) : (
                        <div key={episode.id} className={cardClass} aria-disabled="true">
                          {content}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            ) : null}

            {/* Recommendations based on this title */}
            {recommendationsLoading || recommendations.length > 0 ? (
              <section className="mt-12">
                {recommendationsLoading && recommendations.length === 0 ? (
                  <>
                    <SectionHeading title={t("title.recommended")} icon={Icons.RISING_STAR} />
                    <div className="flex items-center justify-center py-10">
                      <Loading text={t("title.recommendationsLoading")} />
                    </div>
                  </>
                ) : recommendations.length > 0 ? (
                  <MediaRow title={t("title.recommended")} icon={Icons.RISING_STAR} items={recommendations} />
                ) : (
                  <>
                    <SectionHeading title={t("title.recommended")} icon={Icons.RISING_STAR} />
                    <p className="py-4 text-type-secondary">{t("title.noRecommendations")}</p>
                  </>
                )}
              </section>
            ) : null}

            <AdSlot name="title-bottom" className="mt-12" />
          </div>
        )}
      </WideContainer>
    </SubPageLayout>
  );
}
