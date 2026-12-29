import { getRemoteProviderApis } from "@/backend/helpers/providerApi";
import { getProviders } from "@/backend/providers/providers";
import { runBest } from "@/backend/providers/runBest";
import { recordSourceHealth } from "@/backend/providers/sourceHealth";
import type { ScrapeMediaWithOriginalLanguage } from "@/stores/player/slices/source";
import { useSourceAvailability } from "@/stores/sourceAvailability";

// Let the scrape that is still sweeping finish first; the retry only asks one
// source and must not compete with finding the replacement stream.
const RECOVERY_DELAY_MS = 5000;

export interface SourceRecoveryHandle {
  cancel(): void;
}

/**
 * A source that fails on playback (stalled stream, expired token, busy
 * upstream) is checked again in the background while another source plays.
 * When it answers with a playable stream it is marked as working again, so it
 * shows up with a tick in the source list and ranks normally on the next visit.
 */
export function recoverSourceInBackground(options: {
  sourceId: string;
  media: ScrapeMediaWithOriginalLanguage;
  delayMs?: number;
}): SourceRecoveryHandle {
  const controller = new AbortController();
  let cancelled = false;
  const timer = window.setTimeout(() => {
    if (cancelled) return;
    void runBest(
      getProviders(),
      options.media,
      {
        init: () => undefined,
        start: () => undefined,
        update: () => undefined,
        discoverEmbeds: () => undefined,
      },
      getRemoteProviderApis(),
      { signal: controller.signal, onlySourceIds: [options.sourceId] },
    )
      .then((output) => {
        if (!output || cancelled) return;
        recordSourceHealth(options.sourceId, "success");
        useSourceAvailability.getState().setStatus(options.sourceId, "success");
      })
      .catch(() => undefined);
  }, options.delayMs ?? RECOVERY_DELAY_MS);

  return {
    cancel() {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    },
  };
}
