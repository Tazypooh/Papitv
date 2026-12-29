import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMountedState } from "react-use";

import { scrapePartsToProviderMetric, useReportProviders } from "@/backend/helpers/report";
import { PlayableRunOutput } from "@/backend/providers/runBest";
import { Loading } from "@/components/layout/Loading";
import { ScrapingItems, ScrapingSegment, useScrape } from "@/hooks/useProviderScrape";
import type { ScrapeMediaWithOriginalLanguage } from "@/stores/player/slices/source";

import { WarningPart } from "../util/WarningPart";

export interface ScrapingProps {
  media: ScrapeMediaWithOriginalLanguage;
  onPlayable?: (stream: PlayableRunOutput) => void;
  onBetter?: (stream: PlayableRunOutput) => void;
  onGetStream?: (stream: PlayableRunOutput | null) => void;
  onResult?: (sources: Record<string, ScrapingSegment>, sourceOrder: ScrapingItems[]) => void;
}

const FINISHED_STATUSES = new Set<ScrapingSegment["status"]>(["success", "failure", "notfound"]);
// A sweep where sources failed (timed out, upstream hiccup) can come back empty
// even though the title is available; give it another go before saying "not found".
const MAX_SCRAPE_ATTEMPTS = 3;
const RETRY_DELAY_MS = 600;
const RETRY_AFTER_FAILURES = 2;

function shouldRetryScrape(sources: Record<string, ScrapingSegment>): boolean {
  const all = Object.values(sources);
  if (all.length === 0) return true;
  return all.filter((segment) => segment.status === "failure").length >= RETRY_AFTER_FAILURES;
}

export function ScrapingPart(props: ScrapingProps) {
  const { report } = useReportProviders();
  const { startScraping, getScrapeSnapshot, sources } = useScrape();
  const isMounted = useMountedState();
  const { t } = useTranslation();

  const [failedStartScrape, setFailedStartScrape] = useState<boolean>(false);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      let output: PlayableRunOutput | null = null;
      for (let attempt = 0; attempt < MAX_SCRAPE_ATTEMPTS; attempt += 1) {
        output = await startScraping(props.media, props.onPlayable, props.onBetter);
        if (output) break;
        if (attempt === MAX_SCRAPE_ATTEMPTS - 1) break;
        if (!shouldRetryScrape(getScrapeSnapshot().sources)) break;
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        if (!isMounted()) return;
      }
      if (!isMounted()) return;
      const snapshot = getScrapeSnapshot();
      props.onResult?.(snapshot.sources, snapshot.sourceOrder);
      report(scrapePartsToProviderMetric(props.media, snapshot.sourceOrder, snapshot.sources));
      props.onGetStream?.(output);
    })().catch(() => setFailedStartScrape(true));
  }, [startScraping, getScrapeSnapshot, props, report, isMounted]);

  // How far along the source check is: finished scrapers out of all scrapers found.
  const { total, done } = useMemo(() => {
    const segments = Object.values(sources);
    return {
      total: segments.length,
      done: segments.filter((segment) => FINISHED_STATUSES.has(segment.status)).length,
    };
  }, [sources]);

  // The check can grow as embed scrapers are discovered; keep the bar from going backwards.
  const peak = useRef(0);
  if (total > 0 && done === 0) peak.current = 0;
  const live = total === 0 ? 0 : Math.min(99, Math.round((done / total) * 100));
  peak.current = Math.max(peak.current, live);
  const percent = peak.current;

  if (failedStartScrape) return <WarningPart>{t("player.turnstile.error")}</WarningPart>;

  const label = total === 0 ? t("player.loader.starting") : done >= total ? t("player.loader.almostDone") : t("player.loader.checking");

  // Just the pimp bird strutting while the sources load, with the progress underneath.
  return (
    <div className="h-full w-full relative flex flex-col items-center justify-center gap-2 px-8">
      <Loading progress={percent / 100} />
      <div className="w-full max-w-[260px] text-white">
        <div className="mb-2 flex items-baseline justify-between gap-4">
          <span className="text-sm font-medium">{label}</span>
          <span className="text-sm tabular-nums text-type-secondary">{total === 0 ? "" : `${percent}%`}</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div
            className={`h-full rounded-full bg-buttons-purple transition-[width] duration-500 ease-out ${total === 0 ? "animate-pulse" : ""}`}
            style={{ width: total === 0 ? "35%" : `${percent}%` }}
          />
        </div>
        {total > 0 ? (
          <p className="mt-2 text-center text-xs text-type-secondary">{t("player.loader.checked", { done, total })}</p>
        ) : null}
      </div>
    </div>
  );
}
