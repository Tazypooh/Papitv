import { FullScraperEvents, RunOutput } from "@movie-web/providers";
import { RefObject, useCallback, useEffect, useRef, useState } from "react";

import { isExtensionActiveCached } from "@/backend/extension/messaging";
import { prepareStream } from "@/backend/extension/streams";
import { connectServerSideEvents, getCachedMetadata, makeProviderUrl } from "@/backend/helpers/providerApi";
import { getLoadbalancedProviderApiUrl } from "@/backend/providers/fetchers";
import { getProviders } from "@/backend/providers/providers";
import { AUDIO_LANGUAGE_UNVERIFIED, isAllowedAudioProof } from "@/backend/providers/audioVerification";
import { checkStream, STREAM_UNAVAILABLE } from "@/backend/providers/checkStream";
import { runBest, PlayableRunOutput } from "@/backend/providers/runBest";
import { recordSourceHealth } from "@/backend/providers/sourceHealth";
import { preloadStream } from "@/components/player/utils/preloadStream";
import { ScrapeMediaWithOriginalLanguage } from "@/stores/player/slices/source";
import { SourceCheckStatus, useSourceAvailability } from "@/stores/sourceAvailability";
import { isEnglishLanguage, normalizeLanguageCode } from "@/utils/language";

export interface ScrapingItems {
  id: string;
  children: string[];
}

export interface ScrapingSegment {
  name: string;
  id: string;
  embedId?: string;
  status: "failure" | "pending" | "notfound" | "success" | "waiting";
  reason?: string;
  error?: any;
  percentage: number;
}

type ScraperEvent<Event extends keyof FullScraperEvents> = Parameters<NonNullable<FullScraperEvents[Event]>>[0];

let latestScrape = 0;
let activeScrapeController: AbortController | null = null;

/** Stop the scrape that is still sweeping sources in the background. */
export function cancelActiveScrape() {
  activeScrapeController?.abort();
  activeScrapeController = null;
}

function useBaseScrape() {
  const scrapeId = useRef(0);
  const [sources, setSources] = useState<Record<string, ScrapingSegment>>({});
  const [sourceOrder, setSourceOrder] = useState<ScrapingItems[]>([]);
  const [currentSource, setCurrentSource] = useState<string>();
  const sourcesRef = useRef<Record<string, ScrapingSegment>>({});
  const sourceOrderRef = useRef<ScrapingItems[]>([]);
  const topLevelIdsRef = useRef<Set<string>>(new Set());

  const initEvent = useCallback((evt: ScraperEvent<"init">) => {
    scrapeId.current = ++latestScrape;
    const availability = useSourceAvailability.getState();
    availability.reset();
    evt.sourceIds.forEach((id) => availability.setStatus(id, "waiting"));
    const nextSources = evt.sourceIds
      .map((v) => {
        const source = getCachedMetadata().find((s) => s.id === v);
        if (!source) throw new Error("invalid source id");
        const out: ScrapingSegment = {
          name: source.name,
          id: source.id,
          status: "waiting",
          percentage: 0,
        };
        return out;
      })
      .reduce<Record<string, ScrapingSegment>>((a, v) => {
        a[v.id] = v;
        return a;
      }, {});
    const nextSourceOrder = evt.sourceIds.map((v) => ({ id: v, children: [] }));
    sourcesRef.current = nextSources;
    sourceOrderRef.current = nextSourceOrder;
    topLevelIdsRef.current = new Set(evt.sourceIds);
    setSources(nextSources);
    setSourceOrder(nextSourceOrder);
  }, []);

  const startEvent = useCallback((id: ScraperEvent<"start">) => {
    if (scrapeId.current !== latestScrape) return;
    useSourceAvailability.getState().setStatus(id, "pending");
    const nextSources = { ...sourcesRef.current };
    if (nextSources[id]) nextSources[id] = { ...nextSources[id], status: "pending" };
    sourcesRef.current = nextSources;
    setSources(nextSources);
    setCurrentSource(id);
  }, []);

  const updateEvent = useCallback((evt: ScraperEvent<"update">) => {
    if (scrapeId.current !== latestScrape) return;
    useSourceAvailability.getState().setStatus(evt.id, evt.status as SourceCheckStatus);
    if (topLevelIdsRef.current.has(evt.id) && (evt.status === "success" || evt.status === "failure")) {
      recordSourceHealth(evt.id, evt.status);
    }
    const current = sourcesRef.current;
    const segment = current[evt.id];
    if (!segment) return;
    const nextSources = {
      ...current,
      [evt.id]: {
        ...segment,
        status: evt.status,
        reason: evt.reason,
        error: evt.error,
        percentage: evt.percentage,
      },
    };
    sourcesRef.current = nextSources;
    setSources(nextSources);
  }, []);

  const discoverEmbedsEvent = useCallback((evt: ScraperEvent<"discoverEmbeds">) => {
    const nextSources = { ...sourcesRef.current };
    evt.embeds.forEach((v) => {
      const source = getCachedMetadata().find((src) => src.id === v.embedScraperId);
      if (!source) throw new Error("invalid source id");
      nextSources[v.id] = {
        embedId: v.embedScraperId,
        name: source.name,
        id: v.id,
        status: "waiting",
        percentage: 0,
      };
    });

    const source = sourceOrderRef.current.find((v) => v.id === evt.sourceId);
    if (!source) throw new Error("invalid source id");
    const nextSourceOrder = sourceOrderRef.current.map((v) =>
      v.id === evt.sourceId ? { ...v, children: evt.embeds.map((embed) => embed.id) } : v,
    );
    sourcesRef.current = nextSources;
    sourceOrderRef.current = nextSourceOrder;
    setSources(nextSources);
    setSourceOrder(nextSourceOrder);
  }, []);

  const startScrape = useCallback(() => {
    setCurrentSource(undefined);
  }, []);

  const getResult = useCallback((output: PlayableRunOutput | null) => output, []);
  const getScrapeSnapshot = useCallback(
    () => ({ sources: sourcesRef.current, sourceOrder: sourceOrderRef.current }),
    [],
  );

  return {
    initEvent,
    startEvent,
    updateEvent,
    discoverEmbedsEvent,
    startScrape,
    getResult,
    getScrapeSnapshot,
    sources,
    sourceOrder,
    currentSource,
  };
}

export function useScrape() {
  const { sources, sourceOrder, currentSource, updateEvent, discoverEmbedsEvent, initEvent, getResult, getScrapeSnapshot, startEvent, startScrape } = useBaseScrape();

  const startScraping = useCallback(
    async (media: ScrapeMediaWithOriginalLanguage, onPlayable?: (output: PlayableRunOutput) => void, onBetter?: (output: PlayableRunOutput) => void) => {
      // A new episode supersedes the one still sweeping sources for the last one.
      const controller = new AbortController();
      activeScrapeController?.abort();
      activeScrapeController = controller;

      const providerApiUrl = getLoadbalancedProviderApiUrl(); 
      if (providerApiUrl && !isExtensionActiveCached()) {
        startScrape();
        try {
          const baseUrlMaker = makeProviderUrl(providerApiUrl);
          const conn = await connectServerSideEvents<RunOutput | "">(baseUrlMaker.scrapeAll(media), ["completed", "noOutput"]);
          conn.on("init", initEvent);
          conn.on("start", startEvent);
          conn.on("update", updateEvent);
          conn.on("discoverEmbeds", discoverEmbedsEvent);
          const sseOutput = await conn.promise();
          if (sseOutput) {
            const audioProof = await checkStream(sseOutput.stream, media.originalLanguage);
            if (audioProof !== STREAM_UNAVAILABLE && audioProof && isAllowedAudioProof(audioProof, media.originalLanguage)) {
              const playableOutput: PlayableRunOutput = { ...sseOutput, audioProof };
              if (isExtensionActiveCached()) await prepareStream(playableOutput.stream);
              return getResult(playableOutput);
            }
            updateEvent({
              id: sseOutput.sourceId,
              percentage: 100,
              status: "notfound",
              reason: audioProof === STREAM_UNAVAILABLE ? STREAM_UNAVAILABLE : AUDIO_LANGUAGE_UNVERIFIED,
            });
          }
        } catch (error) {
          console.warn("Remote scraper failed; continuing with built-in providers", error);
        }
      }

      startScrape();
      const providers = getProviders();

      let settleFirst: (output: PlayableRunOutput | null) => void = () => undefined;
      const firstResult = new Promise<PlayableRunOutput | null>((resolve) => {
        settleFirst = resolve;
      });
      let settled = false;
      let pendingBest: PlayableRunOutput | null = null;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      const nonEnglishOriginal = !!media.originalLanguage && !isEnglishLanguage(media.originalLanguage);
      const isEnglishCandidate = (output: PlayableRunOutput) =>
        normalizeLanguageCode(output.audioProof.primaryLanguage) === "en" || output.audioProof.language === "en";
      // For anime and foreign titles the first playable stream is often the
      // original-language sub. Give the dub sources a few seconds to arrive so
      // the player starts on English instead of making the viewer switch.
      const settleDelayFor = (output: PlayableRunOutput) => (nonEnglishOriginal && !isEnglishCandidate(output) ? 5000 : 1200);

      const settle = (output: PlayableRunOutput | null) => {
        if (settled) return;
        settled = true;
        if (graceTimer) clearTimeout(graceTimer);
        settleFirst(output);
      };

      void runBest(
        providers,
        media,
        {
          init: initEvent,
          start: startEvent,
          update: updateEvent,
          discoverEmbeds: discoverEmbedsEvent,
          playable: onPlayable,
          best: (candidate) => {
            if (settled) {
              onBetter?.(candidate);
              return;
            }
            preloadStream(candidate.stream);
            const previous = pendingBest;
            pendingBest = candidate;
            if (!graceTimer) {
              graceTimer = setTimeout(() => settle(pendingBest), settleDelayFor(candidate));
              return;
            }
            // The dub just came in: allow a beat for a genuinely English
            // (detected) source before settling on it.
            if (nonEnglishOriginal && (!previous || !isEnglishCandidate(previous)) && isEnglishCandidate(candidate)) {
              clearTimeout(graceTimer);
              graceTimer = setTimeout(() => settle(pendingBest), 900);
            }
          },
        },
        undefined,
        { signal: controller.signal, backgroundRetryTop: true },
      )
        .then((output) => settle(output ?? pendingBest))
        .catch((error) => {
          console.warn("Scraping failed", error);
          settle(null);
        });

      const first = await firstResult;
      if (first && isExtensionActiveCached()) await prepareStream(first.stream);
      return getResult(first);
    },
    [initEvent, startEvent, updateEvent, discoverEmbedsEvent, getResult, startScrape],
  );

  return {
    startScraping,
    getScrapeSnapshot,
    sourceOrder,
    sources,
    currentSource,
  };
}

export function useListCenter(
  containerRef: RefObject<HTMLDivElement | null>,
  listRef: RefObject<HTMLDivElement | null>,
  sourceOrder: ScrapingItems[],
  currentSource: string | undefined,
) {
  const [renderedOnce, setRenderedOnce] = useState(false);

  const updatePosition = useCallback(() => {
    if (!containerRef.current) return;
    if (!listRef.current) return;

    const elements = [...listRef.current.querySelectorAll("div[data-source-id]")] as HTMLDivElement[];

    const currentIndex = elements.findIndex((e) => e.getAttribute("data-source-id") === currentSource);

    const currentElement = elements[currentIndex];

    if (!currentElement) return;

    const containerWidth = containerRef.current.getBoundingClientRect().width;
    const listWidth = listRef.current.getBoundingClientRect().width;

    const containerHeight = containerRef.current.getBoundingClientRect().height;

    const listTop = listRef.current.getBoundingClientRect().top;

    const currentTop = currentElement.getBoundingClientRect().top;
    const currentHeight = currentElement.getBoundingClientRect().height;

    const topDifference = currentTop - listTop;

    const listNewLeft = containerWidth / 2 - listWidth / 2;
    const listNewTop = containerHeight / 2 - topDifference - currentHeight / 2;

    listRef.current.style.transform = `translateY(${listNewTop}px) translateX(${listNewLeft}px)`;
    setTimeout(() => {
      setRenderedOnce(true);
    }, 150);
  }, [currentSource, containerRef, listRef, setRenderedOnce]);

  const updatePositionRef = useRef(updatePosition);

  useEffect(() => {
    updatePosition();
    updatePositionRef.current = updatePosition;
  }, [updatePosition, sourceOrder]);

  useEffect(() => {
    function resize() {
      updatePositionRef.current();
    }
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
    };
  }, []);

  return renderedOnce;
}
