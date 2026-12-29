import { EmbedOutput, NotFoundError, SourcererOutput, Stream } from "@movie-web/providers";
import { useAsyncFn } from "react-use";

import { isExtensionActiveCached } from "@/backend/extension/messaging";
import { prepareStream } from "@/backend/extension/streams";
import {
  connectServerSideEvents,
  getProviderApiUrlForEmbed,
  getProviderApiUrlForSource,
  makeProviderUrl,
} from "@/backend/helpers/providerApi";
import { scrapeSourceOutputToProviderMetric, useReportProviders } from "@/backend/helpers/report";
import { isAllowedAudioProof, UnverifiedAudioError } from "@/backend/providers/audioVerification";
import { checkStream, STREAM_UNAVAILABLE } from "@/backend/providers/checkStream";
import type { AudioLanguageProof } from "@/stores/player/utils/qualities";
import { getLoadbalancedProviderApiUrl } from "@/backend/providers/fetchers";
import { getProviders } from "@/backend/providers/providers";
import { withEnglishCaptions } from "@/backend/providers/subtitles";
import { convertProviderCaption } from "@/components/player/utils/captions";
import { convertRunoutputToSource } from "@/components/player/utils/convertRunoutputToSource";
import { preloadStream } from "@/components/player/utils/preloadStream";
import { useOverlayRouter } from "@/hooks/useOverlayRouter";
import { metaToScrapeMedia } from "@/stores/player/slices/source";
import type { ScrapeMediaWithOriginalLanguage } from "@/stores/player/slices/source";
import { usePlayerStore } from "@/stores/player/store";
import { useSourceAvailability } from "@/stores/sourceAvailability";

type PlayableStream = { stream: Stream; audioProof: AudioLanguageProof };

export async function findPlayableStream(streams: Stream[] | undefined, media: ScrapeMediaWithOriginalLanguage): Promise<PlayableStream | null> {
  for (const stream of streams ?? []) {
    const audioProof = await checkStream(stream, media.originalLanguage);
    if (audioProof === STREAM_UNAVAILABLE) continue;
    if (!audioProof) continue;
    if (!isAllowedAudioProof(audioProof, media.originalLanguage)) continue;
    return { stream: await withEnglishCaptions(stream, media), audioProof };
  }
  return null;
}

export function useEmbedScraping(routerId: string, sourceId: string, url: string, embedId: string) {
  const setSource = usePlayerStore((s) => s.setSource);
  const setCaption = usePlayerStore((s) => s.setCaption);
  const setSourceId = usePlayerStore((s) => s.setSourceId);
  const progress = usePlayerStore((s) => s.progress.time);
  const meta = usePlayerStore((s) => s.meta);
  const router = useOverlayRouter(routerId);
  const { report } = useReportProviders();

  const [request, run] = useAsyncFn(async () => {
    const providerApiUrl = getProviderApiUrlForEmbed(embedId) ?? getLoadbalancedProviderApiUrl();
    let result: EmbedOutput | undefined;
    let usedRemoteApi = false;
    if (!meta) return;
    try {
      if (providerApiUrl && !isExtensionActiveCached()) {
        try {
          const baseUrlMaker = makeProviderUrl(providerApiUrl);
          const conn = await connectServerSideEvents<EmbedOutput>(baseUrlMaker.scrapeEmbed(embedId, url), ["completed", "noOutput"]);
          result = await conn.promise();
          usedRemoteApi = !!result;
        } catch (remoteError) {
          console.warn(`Remote embed scraper failed for ${embedId}; trying the bundled scraper`, remoteError);
        }
      }
      if (!result) {
        result = await getProviders().runEmbedScraper({
          id: embedId,
          url,
        });
      }
    } catch (err) {
      console.error(`Failed to scrape ${embedId}`, err);
      const notFound = err instanceof NotFoundError;
      const status = notFound ? "notfound" : "failed";
      report([scrapeSourceOutputToProviderMetric(meta, sourceId, embedId, status, err)]);
      throw err;
    }
    let playableStream = await findPlayableStream(result.stream, metaToScrapeMedia(meta));
    if (!playableStream && usedRemoteApi) {
      try {
        const localResult = await getProviders().runEmbedScraper({ id: embedId, url });
        playableStream = await findPlayableStream(localResult.stream, metaToScrapeMedia(meta));
      } catch (localError) {
        console.warn(`Bundled embed scraper fallback failed for ${embedId}`, localError);
      }
    }
    if (!playableStream) throw new UnverifiedAudioError();
    report([scrapeSourceOutputToProviderMetric(meta, sourceId, null, "success", null)]);
    if (isExtensionActiveCached()) await prepareStream(playableStream.stream);
    preloadStream(playableStream.stream);
    useSourceAvailability.getState().setStatus(sourceId, "success");
    setSourceId(sourceId);
    setCaption(null);
    setSource(
      convertRunoutputToSource({ stream: playableStream.stream }, playableStream.audioProof),
      convertProviderCaption(playableStream.stream.captions),
      progress,
    );
    router.close();
  }, [embedId, sourceId, meta, router, report, setCaption]);

  return {
    run,
    loading: request.loading,
    errored: !!request.error,
    unverifiedAudio: request.error instanceof UnverifiedAudioError,
  };
}

export function useSourceScraping(sourceId: string | null, routerId: string) {
  const meta = usePlayerStore((s) => s.meta);
  const setSource = usePlayerStore((s) => s.setSource);
  const setCaption = usePlayerStore((s) => s.setCaption);
  const setSourceId = usePlayerStore((s) => s.setSourceId);
  const progress = usePlayerStore((s) => s.progress.time);
  const router = useOverlayRouter(routerId);
  const { report } = useReportProviders();

  const [request, run] = useAsyncFn(async () => {
    if (!sourceId || !meta) return null;
    const scrapeMedia = metaToScrapeMedia(meta);
    const providerApiUrl = getProviderApiUrlForSource(sourceId) ?? getLoadbalancedProviderApiUrl();

    let result: SourcererOutput | undefined;
    let usedRemoteApi = false;
    try {
      if (providerApiUrl && !isExtensionActiveCached()) {
        try {
          const baseUrlMaker = makeProviderUrl(providerApiUrl);
          const conn = await connectServerSideEvents<SourcererOutput>(baseUrlMaker.scrapeSource(sourceId, scrapeMedia), ["completed", "noOutput"]);
          result = await conn.promise();
          usedRemoteApi = !!result;
        } catch (remoteError) {
          console.warn(`Remote source scraper failed for ${sourceId}; trying the bundled scraper`, remoteError);
        }
      }
      if (!result) {
        result = await getProviders().runSourceScraper({
          id: sourceId,
          media: scrapeMedia,
        });
      }
    } catch (err) {
      console.error(`Failed to scrape ${sourceId}`, err);
      const notFound = err instanceof NotFoundError;
      const status = notFound ? "notfound" : "failed";
      useSourceAvailability.getState().setStatus(sourceId, notFound ? "notfound" : "failure");
      report([scrapeSourceOutputToProviderMetric(meta, sourceId, null, status, err)]);
      throw err;
    }
    if (!result) return null;
    report([scrapeSourceOutputToProviderMetric(meta, sourceId, null, "success", null)]);

    let playableStream = await findPlayableStream(result.stream, scrapeMedia);
    if (!playableStream && usedRemoteApi) {
      try {
        const localResult = await getProviders().runSourceScraper({ id: sourceId, media: scrapeMedia });
        playableStream = await findPlayableStream(localResult.stream, scrapeMedia);
        const mergedEmbeds = new Map<string, (typeof localResult.embeds)[number]>();
        [...(result.embeds ?? []), ...(localResult.embeds ?? [])].forEach((embed) => mergedEmbeds.set(`${embed.embedId}:${embed.url}`, embed));
        result = {
          ...result,
          stream: [...(result.stream ?? []), ...(localResult.stream ?? [])],
          embeds: [...mergedEmbeds.values()],
        };
      } catch (localError) {
        console.warn(`Bundled source scraper fallback failed for ${sourceId}`, localError);
      }
    }
    if (playableStream) {
      if (isExtensionActiveCached()) await prepareStream(playableStream.stream);
      preloadStream(playableStream.stream);
      useSourceAvailability.getState().setStatus(sourceId, "success");
      setCaption(null);
      setSource(
        convertRunoutputToSource({ stream: playableStream.stream }, playableStream.audioProof),
        convertProviderCaption(playableStream.stream.captions),
        progress,
      );
      setSourceId(sourceId);
      router.close();
      return null;
    }
    if (!result.embeds.length) {
      useSourceAvailability.getState().setStatus(sourceId, "notfound");
      throw new NotFoundError("No playable streams");
    }
    if (result.embeds.length === 1) {
      const embed = result.embeds[0];
      let embedResult: EmbedOutput | undefined;
      let usedRemoteEmbedApi = false;
      if (!meta) return;
      try {
        if (providerApiUrl && !isExtensionActiveCached()) {
          try {
            const baseUrlMaker = makeProviderUrl(providerApiUrl);
            const conn = await connectServerSideEvents<EmbedOutput>(baseUrlMaker.scrapeEmbed(embed.embedId, embed.url), ["completed", "noOutput"]);
            embedResult = await conn.promise();
            usedRemoteEmbedApi = !!embedResult;
          } catch (remoteError) {
            console.warn(`Remote embed scraper failed for ${embed.embedId}; trying the bundled scraper`, remoteError);
          }
        }
        if (!embedResult) embedResult = await getProviders().runEmbedScraper({ id: embed.embedId, url: embed.url });
      } catch (err) {
        console.error(`Failed to scrape ${embed.embedId}`, err);
        const notFound = err instanceof NotFoundError;
        const status = notFound ? "notfound" : "failed";
        report([scrapeSourceOutputToProviderMetric(meta, sourceId, embed.embedId, status, err)]);
        throw err;
      }
      let verifiedEmbedStream = await findPlayableStream(embedResult.stream, scrapeMedia);
      if (!verifiedEmbedStream && usedRemoteEmbedApi) {
        try {
          const localResult = await getProviders().runEmbedScraper({ id: embed.embedId, url: embed.url });
          verifiedEmbedStream = await findPlayableStream(localResult.stream, scrapeMedia);
        } catch (localError) {
          console.warn(`Bundled embed scraper fallback failed for ${embed.embedId}`, localError);
        }
      }
      if (!verifiedEmbedStream) throw new UnverifiedAudioError();
      report([scrapeSourceOutputToProviderMetric(meta, sourceId, embed.embedId, "success", null)]);
      preloadStream(verifiedEmbedStream.stream);
      useSourceAvailability.getState().setStatus(sourceId, "success");
      setSourceId(sourceId);
      setCaption(null);
      if (isExtensionActiveCached()) await prepareStream(verifiedEmbedStream.stream);
      setSource(
        convertRunoutputToSource({ stream: verifiedEmbedStream.stream }, verifiedEmbedStream.audioProof),
        convertProviderCaption(verifiedEmbedStream.stream.captions),
        progress,
      );
      router.close();
    }
    return result.embeds;
  }, [sourceId, meta, router, setCaption]);

  return {
    run,
    watching: (request.value ?? null) === null,
    loading: request.loading,
    items: request.value,
    notfound: !!(request.error instanceof NotFoundError),
    errored: !!request.error,
    unverifiedAudio: request.error instanceof UnverifiedAudioError,
  };
}
