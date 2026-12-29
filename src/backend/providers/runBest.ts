import { NotFoundError } from "@movie-web/providers";
import type { EmbedOutput, ProviderControls, RunOutput, ScrapeMedia, SourcererOutput, Stream } from "@movie-web/providers";

import { connectServerSideEvents, getRemoteProviderApis, makeProviderUrl } from "@/backend/helpers/providerApi";
import { AUDIO_LANGUAGE_UNVERIFIED, isAllowedAudioProof } from "@/backend/providers/audioVerification";
import { checkStream, STREAM_UNAVAILABLE } from "@/backend/providers/checkStream";
import { getLocalSources } from "@/backend/providers/providerOverrides";
import { isDeadSource, sourcePriorityScore } from "@/backend/providers/sourceHealth";
import { fetchEnglishCaptions, isEnglishSubtitleLanguage } from "@/backend/providers/subtitles";
import { AudioLanguageProof } from "@/stores/player/utils/qualities";
import type { ScrapeMediaWithOriginalLanguage } from "@/stores/player/slices/source";
import { isEnglishLanguage, normalizeLanguageCode } from "@/utils/language";

type UpdateEvt = { id: string; percentage: number; status: string; error?: unknown; reason?: string };

type RunEvents = {
  init: (evt: any) => void;
  start: (id: string) => void;
  update: (evt: any) => void;
  discoverEmbeds: (evt: any) => void;
  playable?: (output: PlayableRunOutput) => void;
  best?: (output: PlayableRunOutput) => void;
};

type LocalSource = ReturnType<typeof getLocalSources>[number];
type ScraperSource = {
  id: string;
  rank: number;
  local?: LocalSource;
  remote?: { url: string; embedIds: Set<string> };
};

export type CandidateStrength = {
  audioRank: number;
  sourceRank: number;
  quality: number;
  captions: number;
};

export type PlayableRunOutput = RunOutput & {
  audioProof: AudioLanguageProof;
  sourceRank?: number;
  strength?: CandidateStrength;
};

type RankedCandidate = {
  output: PlayableRunOutput;
  strength: CandidateStrength;
  sourceIndex: number;
  candidateIndex: number;
};

/** True when `next` is a better pick than `current`; the source order comes first. */
export function isStrongerCandidate(next: PlayableRunOutput, current: PlayableRunOutput): boolean {
  const left = next.strength;
  const right = current.strength;
  if (!left || !right) return (next.sourceRank ?? 0) > (current.sourceRank ?? 0);
  if (left.audioRank !== right.audioRank) return left.audioRank > right.audioRank;
  if (left.sourceRank !== right.sourceRank) return left.sourceRank > right.sourceRank;
  if (left.quality !== right.quality) return left.quality > right.quality;
  if (left.captions !== right.captions) return left.captions > right.captions;
  return false;
}

function outranksCandidate(next: RankedCandidate, current: RankedCandidate): boolean {
  const a = next.strength;
  const b = current.strength;
  if (a.audioRank !== b.audioRank) return a.audioRank > b.audioRank;
  if (a.sourceRank !== b.sourceRank) return a.sourceRank > b.sourceRank;
  if (a.quality !== b.quality) return a.quality > b.quality;
  if (a.captions !== b.captions) return a.captions > b.captions;
  if (next.sourceIndex !== current.sourceIndex) return next.sourceIndex < current.sourceIndex;
  return next.candidateIndex < current.candidateIndex;
}

const qualityScore: Record<string, number> = {
  "4k": 60,
  "1080": 50,
  "720": 40,
  "480": 30,
  "360": 20,
  unknown: 10,
};

// adaptive HLS picks its own top level, treat as 1080-class
const hlsScore = 45;

function scoreStream(stream: Stream): number {
  if (stream.type === "hls") return hlsScore;
  let best = 0;
  for (const q of Object.keys(stream.qualities ?? {})) {
    best = Math.max(best, qualityScore[q] ?? 0);
  }
  return best;
}

function countCaptions(stream: Stream): number {
  return stream.captions?.length ?? 0;
}

/** True when the scraper itself declares the stream's audio as English (not just an original-language guess). */
function declaresEnglishAudio(stream: Stream): boolean {
  const metadata = stream as Stream & { audioLanguage?: string; audio?: { language?: string } };
  const language = metadata.audioLanguage?.trim() || metadata.audio?.language?.trim();
  return !!language && isEnglishLanguage(language);
}

const captionLookupTimeoutMs = 3000;

/** Streams from some scrapers come without English subtitles; top them up from the subtitle index. */
async function addEnglishCaptions(stream: Stream, getFallbackCaptions: () => Promise<Stream["captions"]>): Promise<Stream> {
  const hasEnglishCaptions = stream.captions?.some((caption) => isEnglishSubtitleLanguage(caption.language));
  if (hasEnglishCaptions) return stream;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const lookup = getFallbackCaptions().then((captions) => {
      if (captions.length === 0) return stream;
      const existing = stream.captions ?? [];
      const seen = new Set(existing.map((caption) => caption.url));
      return { ...stream, captions: [...existing, ...captions.filter((caption) => !seen.has(caption.url))] } as Stream;
    });
    return await Promise.race([
      lookup,
      new Promise<Stream>((resolve) => {
        timer = setTimeout(() => resolve(stream), captionLookupTimeoutMs);
      }),
    ]);
  } catch {
    return stream;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function scrapeFailureUpdate(id: string, error: unknown): UpdateEvt {
  if (error instanceof NotFoundError) {
    return { id, percentage: 100, status: "notfound", reason: error.message };
  }
  return { id, percentage: 100, status: "failure", error };
}

async function scrapeRemoteSource(url: string, id: string, media: ScrapeMedia, onUpdate: (event: UpdateEvt) => void) {
  const connection = await connectServerSideEvents<SourcererOutput>(makeProviderUrl(url).scrapeSource(id, media), ["completed", "noOutput"]);
  connection.on("update", onUpdate);
  return connection.promise();
}

async function scrapeRemoteEmbed(url: string, id: string, embedUrl: string, onUpdate: (event: UpdateEvt) => void) {
  const connection = await connectServerSideEvents<EmbedOutput>(makeProviderUrl(url).scrapeEmbed(id, embedUrl), ["completed", "noOutput"]);
  connection.on("update", onUpdate);
  return connection.promise();
}

type SourceOutcome = "success" | "notfound" | "failure";

// Sources in the same family (Cinejoy and its named servers, LookMovie and its
// per-quality entries) share one retry slot so the best providers are retried
// without spending every retry on one family's mirrors.
function sourceFamily(id: string): string {
  if (id.startsWith("cinejoy")) return "cinejoy";
  const dash = id.indexOf("-");
  return dash === -1 ? id : id.slice(0, dash);
}

function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** Scrapes bundled and configured provider APIs, selecting only streams with verified English audio. */
export async function runBest(
  providers: ProviderControls,
  media: ScrapeMediaWithOriginalLanguage,
  events: RunEvents,
  remoteApis = getRemoteProviderApis(),
  options: {
    sourceTimeoutMs?: number;
    embedTimeoutMs?: number;
    signal?: AbortSignal;
    onlySourceIds?: string[];
    backgroundRetryTop?: boolean;
    retryDelaysMs?: number[];
  } = {},
): Promise<PlayableRunOutput | null> {
  const sourceTimeoutMs = options.sourceTimeoutMs ?? 12_000;
  const embedTimeoutMs = options.embedTimeoutMs ?? 12_000;
  const isCancelled = () => options.signal?.aborted === true;
  const availableSources = new Map(providers.listSources().map((source) => [source.id, source]));
  const browserEmbedIds = new Set(providers.listEmbeds().map((embed) => embed.id));
  const localSources = getLocalSources()
    .filter((source) => {
      const metadata = availableSources.get(source.id);
      return !!metadata && (!metadata.mediaTypes || metadata.mediaTypes.includes(media.type));
    })
    .map<ScraperSource>((source) => ({ id: source.id, rank: source.rank, local: source }));
  const localSourceIds = new Set(localSources.map((source) => source.id));
  const remoteSources = new Map<string, ScraperSource>();

  remoteApis.forEach((api) => {
    const embedIds = new Set(api.metadata.filter((entry) => entry.type === "embed").map((entry) => entry.id));
    api.metadata
      .filter((entry) => entry.type === "source" && (!entry.mediaTypes || entry.mediaTypes.includes(media.type)))
      .forEach((entry) => {
        if (localSourceIds.has(entry.id) || remoteSources.has(entry.id)) return;
        remoteSources.set(entry.id, { id: entry.id, rank: entry.rank, remote: { url: api.url, embedIds } });
      });
  });

  const rank = (source: ScraperSource) => {
    // Keep anime sources available, but don't hold up the reliable general
    // providers in the shared resolver queue for English originals.
    const anime = ["zensub", "zendub", "aniembed"].includes(source.id) || source.id.startsWith("zensub-") || source.id.startsWith("zendub-");
    return (
      sourcePriorityScore(source.id, source.rank) -
      (anime && isEnglishLanguage(media.originalLanguage) ? 250 : 0)
    );
  };
  const candidates = [...localSources, ...remoteSources.values()]
    .filter((source) => !options.onlySourceIds || options.onlySourceIds.includes(source.id))
    .sort((a, b) => rank(b) - rank(a));
  // Sources that have never returned a working stream are tried after the
  // rest instead of being dropped forever, so a source that had a bad run can
  // still recover and show up in the source list.
  const alive = candidates.filter((source) => !isDeadSource(source.id));
  const dead = candidates.filter((source) => isDeadSource(source.id));
  const sources = [...alive, ...dead];
  events.init({ sourceIds: sources.map((source) => source.id) });

  const bestEnglish: { value: RankedCandidate | null } = { value: null };

  let fallbackCaptions: Promise<Stream["captions"]> | null = null;
  const getFallbackCaptions = () => {
    if (!fallbackCaptions) fallbackCaptions = fetchEnglishCaptions(media);
    return fallbackCaptions;
  };

  type Verdict = "ok" | "unverified" | "unavailable";
  const consider = async (sourceId: string, embedId: string | undefined, stream: Stream, sourceIndex: number, candidateIndex: number): Promise<Verdict> => {
    let audioProof: Awaited<ReturnType<typeof checkStream>> = await checkStream(stream, media.originalLanguage);
    if (audioProof === STREAM_UNAVAILABLE) {
      // Stream CDNs often answer a burst with a short block; a small pause and
      // one more look keeps a working source from being written off.
      await new Promise((resolve) => setTimeout(resolve, 400));
      audioProof = await checkStream(stream, media.originalLanguage);
    }
    if (typeof audioProof === "string") return "unavailable";
    if (!audioProof) return "unverified";
    // For titles whose original language is not English, a stream whose audio
    // could not be inspected is still watchable (it carries the original audio);
    // keep it as a lower-ranked fallback so foreign films and shows play too.
    const acceptUnknownAudio = !!media.originalLanguage && !isEnglishLanguage(media.originalLanguage);
    if (audioProof.language !== "en" && !acceptUnknownAudio) return "unverified";
    // Only English, or the title's own original language (anime sub), may play.
    // A Hindi-first stream tagged "English" by its scraper is turned away here.
    if (!isAllowedAudioProof(audioProof, media.originalLanguage)) return "unverified";
    // VidRock and VidRift serve multi-audio Indian encodes whose English label
    // is often false; without real audio-language evidence (PMT/moov metadata or
    // an English HLS rendition) their word is not enough.
    const untrustedLabel = sourceId.startsWith("vidrock") || sourceId.startsWith("vidrift");
    if (untrustedLabel && !audioProof.primaryLanguage && audioProof.tracks.length === 0) return "unverified";

    // Only the stream's own subtitles count when comparing sources; the generic
    // fallback subtitles are added afterwards and would make every stream look alike.
    const ownCaptions = countCaptions(stream);
    const playableStream = await addEnglishCaptions(stream, getFallbackCaptions);
    const score = scoreStream(playableStream);
    // A PMT-audited English default outranks everything; a stream detected as
    // playing its original language stays as the sub fallback; scraper-declared
    // English and an actual English audio track keep their usual weight.
    const primaryLanguage = normalizeLanguageCode(audioProof.primaryLanguage);
    const audioRank = primaryLanguage === "en" ? 3 : primaryLanguage ? 1 : audioProof.tracks.length > 0 || declaresEnglishAudio(stream) ? 2 : 1;
    const sourceRank = sources[sourceIndex] ? rank(sources[sourceIndex]) : 0;
    // The curated source order decides between working sources (best source
    // first); stream quality and subtitles only break ties inside that order.
    const strength: CandidateStrength = { audioRank, sourceRank, quality: score, captions: ownCaptions };
    const candidate: RankedCandidate = {
      output: { sourceId, embedId, stream: playableStream, audioProof, sourceRank, strength },
      strength,
      sourceIndex,
      candidateIndex,
    };
    // A confirmed-playable alternative is kept in reserve even if it is not
    // the best one right now. The player starts it only if the first fails.
    events.playable?.(candidate.output);

    const currentBest = bestEnglish.value;
    if (!currentBest || outranksCandidate(candidate, currentBest)) {
      bestEnglish.value = candidate;
      events.best?.(candidate.output);
    }
    return "ok";
  };

  const scrapeSource = async (source: ScraperSource, sourceIndex: number): Promise<SourceOutcome> => {
    if (isCancelled()) return "failure";
    events.start(source.id);
    let sourceHadUnverifiedAudio = false;
    let sourceHadVerifiedAudio = false;
    let sourceHadUnavailable = false;
    let sourceReportedSuccess = false;
    let sourceScraperActive = true;
    let attemptToken = 0;
    let candidateIndex = 0;
    // Let the source menu and backup queue see a source as soon as one of its
    // streams is verified, instead of waiting for every other stream and embed
    // it offers to finish checking.
    const markSourceSuccess = () => {
      if (sourceReportedSuccess) return;
      sourceReportedSuccess = true;
      events.update({ id: source.id, percentage: 100, status: "success", reason: undefined });
    };

    try {
      // A scraper that wedges on a dead upstream must not pin one of the worker
      // slots for the whole scrape; give each attempt a hard budget.
      const scrapeOnce = () =>
        new Promise<SourcererOutput>((resolve, reject) => {
          const attempt = ++attemptToken;
          let done = false;
          let timer: ReturnType<typeof setTimeout> | undefined;
          function finish(error?: unknown, value?: SourcererOutput) {
            if (done) return;
            done = true;
            if (timer) clearTimeout(timer);
            options.signal?.removeEventListener("abort", onAbort);
            if (error) reject(error);
            else resolve(value as SourcererOutput);
          }
          function onAbort() {
            if (attempt === attemptToken) sourceScraperActive = false;
            finish(new Error("Source cancelled"));
          }
          timer = setTimeout(() => {
            if (attempt === attemptToken) sourceScraperActive = false;
            finish(new Error(`Source ${source.id} timed out`));
          }, sourceTimeoutMs);
          const onSourceUpdate = (evt: UpdateEvt) => {
            if (sourceScraperActive && attempt === attemptToken) events.update({ ...evt, id: source.id });
          };
          if (options.signal?.aborted) {
            onAbort();
            return;
          }
          options.signal?.addEventListener("abort", onAbort, { once: true });
          const run = source.local
            ? providers.runSourceScraper({
                id: source.id,
                media,
                events: { update: onSourceUpdate },
              })
            : scrapeRemoteSource(source.remote!.url, source.id, media, onSourceUpdate);
          run.then(
            (value) => finish(undefined, value),
            (error) => finish(error),
          );
        });

      // A source that fails for a reason other than "not found" (a busy upstream,
      // a dropped connection through the proxy) gets one more go before it is
      // written off; this is what kept sources showing as dead when they work.
      let out: SourcererOutput;
      try {
        out = await scrapeOnce();
      } catch (error) {
        if (error instanceof NotFoundError || isCancelled()) throw error;
        await new Promise((resolve) => setTimeout(resolve, 600));
        sourceScraperActive = true;
        events.update({ id: source.id, percentage: 10, status: "pending" });
        out = await scrapeOnce();
      }
      sourceScraperActive = false;
      if (isCancelled()) return sourceHadVerifiedAudio ? "success" : "failure";

      for (const stream of out.stream ?? []) {
        if (isCancelled()) return "failure";
        const verdict = await consider(source.id, undefined, stream, sourceIndex, candidateIndex++);
        sourceHadVerifiedAudio ||= verdict === "ok";
        sourceHadUnverifiedAudio ||= verdict === "unverified";
        sourceHadUnavailable ||= verdict === "unavailable";
        if (verdict === "ok") markSourceSuccess();
      }

      const allowedEmbedIds = source.remote?.embedIds ?? browserEmbedIds;
      const embeds = (out.embeds ?? []).filter((embed) => allowedEmbedIds.has(embed.embedId));
      const discovered = embeds.map((embed, index) => ({ id: `${source.id}-${index}`, embedScraperId: embed.embedId }));
      if (discovered.length > 0) events.discoverEmbeds({ sourceId: source.id, embeds: discovered });

      for (let index = 0; index < embeds.length; index += 1) {
        if (isCancelled()) return "failure";
        const embed = embeds[index];
        const embedEventId = discovered[index].id;
        events.start(embedEventId);
        let embedHadUnverifiedAudio = false;
        let embedHadVerifiedAudio = false;
        let embedHadUnavailable = false;
        let embedScraperActive = true;
        try {
          const onEmbedUpdate = (evt: UpdateEvt) => {
            if (embedScraperActive) events.update({ ...evt, id: embedEventId });
          };
          const embedOut = await new Promise<EmbedOutput>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`Embed ${embed.embedId} timed out`)), embedTimeoutMs);
            const run = source.remote
              ? scrapeRemoteEmbed(source.remote.url, embed.embedId, embed.url, onEmbedUpdate)
              : providers.runEmbedScraper({
                  id: embed.embedId,
                  url: embed.url,
                  events: { update: onEmbedUpdate },
                });
            run.then(
              (value) => {
                clearTimeout(timer);
                resolve(value);
              },
              (error) => {
                clearTimeout(timer);
                reject(error);
              },
            );
          });
          embedScraperActive = false;
          for (const stream of embedOut.stream ?? []) {
            const verdict = await consider(source.id, embed.embedId, stream, sourceIndex, candidateIndex++);
            const verified = verdict === "ok";
            embedHadVerifiedAudio ||= verified;
            embedHadUnverifiedAudio ||= verdict === "unverified";
            embedHadUnavailable ||= verdict === "unavailable";
            sourceHadVerifiedAudio ||= verified;
            sourceHadUnverifiedAudio ||= verdict === "unverified";
            sourceHadUnavailable ||= verdict === "unavailable";
          }
          events.update({
            id: embedEventId,
            percentage: 100,
            status: embedHadVerifiedAudio ? "success" : embedHadUnavailable ? "failure" : "notfound",
            reason: !embedHadVerifiedAudio && embedHadUnverifiedAudio ? AUDIO_LANGUAGE_UNVERIFIED : undefined,
          });
          if (embedHadVerifiedAudio) markSourceSuccess();
        } catch (error) {
          embedScraperActive = false;
          events.update(scrapeFailureUpdate(embedEventId, error));
        }
      }

      if (!sourceReportedSuccess) {
        events.update({
          id: source.id,
          percentage: 100,
          status: sourceHadVerifiedAudio ? "success" : sourceHadUnavailable ? "failure" : "notfound",
          reason: sourceHadVerifiedAudio ? undefined : sourceHadUnavailable ? STREAM_UNAVAILABLE : sourceHadUnverifiedAudio ? AUDIO_LANGUAGE_UNVERIFIED : undefined,
        });
      }
      return sourceReportedSuccess || sourceHadVerifiedAudio ? "success" : sourceHadUnavailable ? "failure" : "notfound";
    } catch (error) {
      sourceScraperActive = false;
      events.update(scrapeFailureUpdate(source.id, error));
      return error instanceof NotFoundError ? "notfound" : "failure";
    }
  };

  const outcomes = new Map<string, SourceOutcome>();
  const runSource = async (source: ScraperSource, index: number) => {
    const outcome = await scrapeSource(source, index);
    outcomes.set(source.id, outcome);
    return outcome;
  };

  // Bounded concurrency: opening every source at once saturates a phone's
  // network and the shared proxy, which is what made working sources time out.
  // Higher-ranked (reliable) sources run in the first wave and settle playback;
  // the sweep keeps running afterwards so backups keep filling the source menu
  // even while the video is already playing.
  const MAX_CONCURRENT_SOURCES = 20;
  let nextSource = 0;
  const worker = async () => {
    while (nextSource < sources.length && !isCancelled()) {
      const index = nextSource;
      nextSource += 1;
      await runSource(sources[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_SOURCES, sources.length) }, () => worker()));

  const initialBest = bestEnglish.value?.output ?? null;
  if (!options.backgroundRetryTop || isCancelled()) return initialBest;

  // The best providers sometimes fail on a single busy upstream or a dropped
  // proxy request. Keep checking the sources ranked above the one now playing
  // (even after playback has started) so the best source available is always
  // the one on screen; a source that loads later is switched to automatically.
  const retrySourceLimit = 8;
  const retryFamilies = new Set<string>();
  const retryTargets: Array<{ source: ScraperSource; index: number }> = [];
  const initialBestIndex = bestEnglish.value?.sourceIndex ?? Number.POSITIVE_INFINITY;
  for (let index = 0; index < sources.length; index += 1) {
    // Nothing ranked below the source that is already playing can improve it.
    if (index >= initialBestIndex) break;
    const source = sources[index];
    const family = sourceFamily(source.id);
    if (retryFamilies.has(family)) continue;
    retryFamilies.add(family);
    if (outcomes.get(source.id) !== "success") retryTargets.push({ source, index });
    if (retryFamilies.size >= retrySourceLimit) break;
  }
  if (retryTargets.length === 0) return initialBest;

  // While something plays, the top sources keep being rechecked for as long as
  // the player stays open; when nothing played yet, two quick retries are enough
  // before the scrape reports back and the player tries again.
  const retryDelays = options.retryDelaysMs ?? (initialBest ? [2500, 7000, 15000, 30000, 60000] : [2500, 7000]);
  const maxRounds = initialBest ? Number.POSITIVE_INFINITY : retryDelays.length;
  const runRetries = async () => {
    for (let round = 0; round < maxRounds; round += 1) {
      if (isCancelled()) return;
      await waitForRetry(retryDelays[Math.min(round, retryDelays.length - 1)], options.signal);
      if (isCancelled()) return;
      const bestSourceIndex = bestEnglish.value?.sourceIndex ?? Number.POSITIVE_INFINITY;
      const remaining = retryTargets.filter(
        (target) => outcomes.get(target.source.id) !== "success" && target.index < bestSourceIndex,
      );
      if (remaining.length === 0) return;
      await Promise.all(remaining.map((target) => runSource(target.source, target.index)));
    }
  };
  if (initialBest) {
    void runRetries().catch(() => undefined);
    return initialBest;
  }
  await runRetries();
  return bestEnglish.value?.output ?? null;
}
