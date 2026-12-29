import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isExtensionActiveCached } from "@/backend/extension/messaging";
import { useSourceAvailability } from "@/stores/sourceAvailability";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { useAsync } from "react-use";

import { usePlayer } from "@/components/player/hooks/usePlayer";
import { usePlayerMeta } from "@/components/player/hooks/usePlayerMeta";
import { PlayableRunOutput } from "@/backend/providers/runBest";
import { recordSourceHealth } from "@/backend/providers/sourceHealth";
import { recoverSourceInBackground, SourceRecoveryHandle } from "@/backend/providers/sourceRecovery";
import { createStartupQueue } from "@/backend/providers/startupQueue";
import { Loading } from "@/components/layout/Loading";
import { withEnglishCaptions } from "@/backend/providers/subtitles";
import { convertProviderCaption } from "@/components/player/utils/captions";
import { convertRunoutputToSource } from "@/components/player/utils/convertRunoutputToSource";
import { cancelActiveScrape, ScrapingItems, ScrapingSegment } from "@/hooks/useProviderScrape";
import { useQueryParam } from "@/hooks/useQueryParams";
import { MetaPart } from "@/pages/parts/player/MetaPart";
import { PlaybackErrorPart } from "@/pages/parts/player/PlaybackErrorPart";
import { PlayerPart } from "@/pages/parts/player/PlayerPart";
import { ScrapeErrorPart } from "@/pages/parts/player/ScrapeErrorPart";
import { ScrapingPart } from "@/pages/parts/player/ScrapingPart";
import { useLastNonPlayerLink } from "@/stores/history";
import { PlayerMeta, playerStatus } from "@/stores/player/slices/source";
import { usePlayerStore } from "@/stores/player/store";
import { needsOnboarding } from "@/utils/onboarding";
import { parseTimestamp } from "@/utils/timestamp";

export function RealPlayerView() {
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{
    media: string;
    episode?: string;
    season?: string;
  }>();
  const [errorData, setErrorData] = useState<{
    sources: Record<string, ScrapingSegment>;
    sourceOrder: ScrapingItems[];
  } | null>(null);
  const [startAtParam] = useQueryParam("t");
  const { status, playMedia, reset, setScrapeNotFound, setScrapeStatus, shouldStartFromBeginning, setShouldStartFromBeginning } = usePlayer();
  const { setPlayerMeta, scrapeMedia } = usePlayerMeta();
  const backUrl = useLastNonPlayerLink();

  const paramsData = JSON.stringify({
    media: params.media,
    season: params.season,
    episode: params.episode,
  });
  const queue = useMemo(() => createStartupQueue(), [paramsData]);
  const selected = usePlayerStore((state) => state.source);
  const display = usePlayerStore((state) => state.display);
  useEffect(() => {
    if (!display) return;
    const onPlay = () => {
      const state = usePlayerStore.getState();
      if (state.sourceId) recordSourceHealth(state.sourceId, "success");
    };
    display.on("play", onPlay);
    return () => display.off("play", onPlay);
  }, [display]);
  const [exhausted, setExhausted] = useState(false);
  const automaticSource = useRef<typeof selected>(null);
  const initialPosition = useRef<number>();
  useEffect(() => {
    automaticSource.current = null;
    initialPosition.current = undefined;
    setExhausted(false);
    reset();
  }, [paramsData, reset]);
  useEffect(() => () => cancelActiveScrape(), []);

  const metaChange = useCallback(
    (meta: PlayerMeta) => {
      const search = new URLSearchParams(location.search);
      search.delete("t");
      // Switching episodes closes the overlay it was picked from.
      search.delete("r");
      const pathname = meta?.type === "show" ? `/media/${params.media}/${meta.season?.tmdbId}/${meta.episode?.tmdbId}` : `/media/${params.media}`;
      navigate({ pathname, search: search.toString() });
    },
    [location.search, navigate, params],
  );

  
  /**
   * @Author: FreeServiceSource
   * @description: 视频在加载之后做信息处理
   * @return {*}
   * @Date: 2024-08-17
   */
  const playAfterScrape = useCallback(
    (out: PlayableRunOutput | null) => {
      if (!out) return;

      let startAt: number | undefined;
      if (startAtParam) startAt = parseTimestamp(startAtParam) ?? undefined;

      const source = convertRunoutputToSource(out, out.audioProof);
      const captions = convertProviderCaption(out.stream.captions);
      if (!automaticSource.current) initialPosition.current = shouldStartFromBeginning ? 0 : startAt;
      automaticSource.current = source;
      queue.markTried(out);
      useSourceAvailability.getState().setStatus(out.sourceId, "success");
      playMedia(source, captions, out.sourceId, initialPosition.current);
      setShouldStartFromBeginning(false);

      // Captions can take longer than the scrape is willing to wait for; keep
      // fetching them and attach them to the player once they arrive.
      if (captions.length === 0 && scrapeMedia) {
        void withEnglishCaptions(out.stream, scrapeMedia)
          .then((stream) => {
            const extra = convertProviderCaption(stream.captions);
            if (extra.length === 0) return;
            const state = usePlayerStore.getState();
            if (state.sourceId !== out.sourceId || state.source !== source) return;
            state.setCaptionList(extra);
          })
          .catch(() => undefined);
      }
    },
    [playMedia, scrapeMedia, startAtParam, shouldStartFromBeginning, setShouldStartFromBeginning, queue],
  );

  const playNext = useRef(playAfterScrape);
  useEffect(() => { playNext.current = playAfterScrape; }, [playAfterScrape]);
  const sourceRecoveries = useRef<Set<SourceRecoveryHandle>>(new Set());
  useEffect(() => {
    const recoveries = sourceRecoveries.current;
    return () => {
      recoveries.forEach((handle) => handle.cancel());
      recoveries.clear();
    };
  }, [paramsData]);
  const recovering = status === playerStatus.PLAYBACK_ERROR && !!selected && !exhausted && !isExtensionActiveCached();
  useEffect(() => {
    const state = usePlayerStore.getState();
    if (!recovering || !state.sourceId || state.source !== selected) return;
    const failedId = state.sourceId;
    useSourceAvailability.getState().setStatus(failedId, "failure");
    recordSourceHealth(failedId, "failure");
    // Put the failed source back in working order while another one plays.
    if (scrapeMedia) {
      sourceRecoveries.current.add(recoverSourceInBackground({ sourceId: failedId, media: scrapeMedia }));
    }
    return queue.next(failedId, (next) => {
      const current = usePlayerStore.getState();
      if (current.status !== playerStatus.PLAYBACK_ERROR || current.source !== selected) return;
      if (!next) return setExhausted(true);
      playNext.current(next);
    });
  }, [recovering, selected, queue, scrapeMedia]);

  return (
    <PlayerPart backUrl={backUrl} onMetaChange={metaChange}>
      {status === playerStatus.IDLE ? <MetaPart onGetMeta={setPlayerMeta} /> : null}
      {status === playerStatus.SCRAPING && scrapeMedia ? (
        <ScrapingPart
          media={scrapeMedia}
          onResult={(sources, sourceOrder) => {
            setErrorData({
              sourceOrder,
              sources,
            });
            setScrapeNotFound();
          }}
          onPlayable={queue.add}
          onGetStream={playAfterScrape}
        />
      ) : null}
      {status === playerStatus.SCRAPE_NOT_FOUND && errorData ? (
        <ScrapeErrorPart
          data={errorData}
          onRetry={
            scrapeMedia
              ? () => {
                  setErrorData(null);
                  setScrapeStatus();
                }
              : undefined
          }
        />
      ) : null}
      {recovering ? <Loading text="Trying another source…" /> : status === playerStatus.PLAYBACK_ERROR ? <PlaybackErrorPart /> : null}
    </PlayerPart>
  );
}

export function PlayerView() {
  const loc = useLocation();
  const { loading, error, value } = useAsync(() => {
    return needsOnboarding();
  });

  if (error) throw new Error("Failed to detect onboarding");
  if (loading) return null;
  if (value)
    return (
      <Navigate
        replace
        to={{
          pathname: "/onboarding",
          search: `redirect=${encodeURIComponent(loc.pathname)}`,
        }}
      />
    );
  return <RealPlayerView />;
}

export default PlayerView;
