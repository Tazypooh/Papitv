import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { getMediaDetails } from "@/backend/metadata/tmdb";
import { TMDBContentTypes } from "@/backend/metadata/types/tmdb";
import { getProviders } from "@/backend/providers/providers";
import { AudioPreference } from "@/components/player/display/displayInterface";
import { findPlayableStream } from "@/components/player/hooks/useSourceSelection";
import { convertProviderCaption } from "@/components/player/utils/captions";
import { audioTrackMode, isDubAudio } from "@/components/player/utils/audioMode";
import { convertRunoutputToSource } from "@/components/player/utils/convertRunoutputToSource";
import { preloadStream } from "@/components/player/utils/preloadStream";
import { metaToScrapeMedia, PlayerMeta } from "@/stores/player/slices/source";
import { usePlayerStore } from "@/stores/player/store";
import { useSourceAvailability } from "@/stores/sourceAvailability";

type AnimeMode = "sub" | "dub";

const MODE_SOURCE_ID: Record<AnimeMode, string> = { sub: "zensub", dub: "zendub" };
const SWITCH_TIMEOUT_MS = 12000;
const FAILED_LABEL_MS = 3200;

type GenreLike = { id?: number; name?: string };
type DetailsLike = { genres?: GenreLike[]; original_language?: string };

/** Anime: Japanese (or Chinese) animation. */
export function isAnimeDetails(details: DetailsLike | null | undefined): boolean {
  if (!details) return false;
  const language = (details.original_language ?? "").toLowerCase();
  if (language !== "ja" && language !== "zh") return false;
  const genres = Array.isArray(details.genres) ? details.genres : [];
  return genres.some((genre) => genre?.id === 16 || /animation/i.test(genre?.name ?? ""));
}

// The player controls unmount while the UI is hidden, so both the anime check
// and an in-flight switch live out here. Hiding the controls must not cancel a
// switch that is still loading.
const animeCache = new Map<string, boolean>();

type SwitchSnapshot = {
  metaKey: string | null;
  busy: boolean;
  target: AnimeMode | null;
  failed: AnimeMode | null;
};

const idleSwitchState: SwitchSnapshot = { metaKey: null, busy: false, target: null, failed: null };
let switchState: SwitchSnapshot = idleSwitchState;
const switchListeners = new Set<() => void>();
let activeSwitchAttempt = 0;
let failedTimer: number | undefined;

function metaSwitchKey(meta: PlayerMeta | null): string | null {
  if (!meta) return null;
  return `${meta.type}:${meta.tmdbId}:${meta.season?.tmdbId ?? ""}:${meta.episode?.tmdbId ?? ""}`;
}

function setSwitchState(next: SwitchSnapshot) {
  switchState = next;
  switchListeners.forEach((listener) => listener());
}

function subscribeSwitch(listener: () => void) {
  switchListeners.add(listener);
  return () => {
    switchListeners.delete(listener);
  };
}

function getSwitchState() {
  return switchState;
}

function clearFailedLabel() {
  if (failedTimer !== undefined) {
    window.clearTimeout(failedTimer);
    failedTimer = undefined;
  }
  if (switchState.failed) setSwitchState({ ...switchState, failed: null });
}

function showFailedLabel(mode: AnimeMode, key: string) {
  if (failedTimer !== undefined) window.clearTimeout(failedTimer);
  setSwitchState({ metaKey: key, busy: false, target: null, failed: mode });
  failedTimer = window.setTimeout(() => {
    failedTimer = undefined;
    if (switchState.failed === mode) setSwitchState({ ...switchState, failed: null });
  }, FAILED_LABEL_MS);
}

function useAnimeTitle(): boolean {
  const meta = usePlayerStore((s) => s.meta);
  const key = meta?.tmdbId ? `${meta.type}:${meta.tmdbId}` : null;
  const [detected, setDetected] = useState<{ key: string; anime: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const tmdbId = meta?.tmdbId;
    if (!tmdbId) return;
    const cacheKey = `${meta.type}:${tmdbId}`;
    if (animeCache.has(cacheKey)) return;
    const language = (meta.originalLanguage ?? "").toLowerCase();
    if (language && language !== "ja" && language !== "zh") {
      animeCache.set(cacheKey, false);
      return;
    }
    const type = meta.type === "show" ? TMDBContentTypes.TV : TMDBContentTypes.MOVIE;
    getMediaDetails(tmdbId, type)
      .then((details) => {
        const anime = isAnimeDetails(details as unknown as DetailsLike);
        animeCache.set(cacheKey, anime);
        if (!cancelled) setDetected({ key: cacheKey, anime });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [meta?.tmdbId, meta?.type, meta?.originalLanguage]);

  if (!key) return false;
  const cached = animeCache.get(key);
  if (cached !== undefined) return cached;
  return detected?.key === key ? detected.anime : false;
}

async function loadAnimeMode(mode: AnimeMode, meta: PlayerMeta) {
  const sourceId = MODE_SOURCE_ID[mode];
  const scrapeMedia = metaToScrapeMedia(meta);
  const result = await getProviders().runSourceScraper({ id: sourceId, media: scrapeMedia });
  const playable = await findPlayableStream(result.stream, scrapeMedia);
  if (!playable) throw new Error(`No ${mode} stream`);
  return { sourceId, playable };
}

type PlayableStreamSource = NonNullable<Awaited<ReturnType<typeof findPlayableStream>>>;

function modePreference(mode: AnimeMode): AudioPreference {
  return mode === "dub" ? "en" : "original";
}

function applyAnimeMode(sourceId: string, playable: PlayableStreamSource, mode: AnimeMode) {
  const store = usePlayerStore.getState();
  // A stream carrying both audio languages picks the one the toggle asked for.
  store.display?.setAudioPreference(modePreference(mode));
  preloadStream(playable.stream);
  const startAt = store.progress.time;
  const source = convertRunoutputToSource({ stream: playable.stream }, playable.audioProof);
  const captions = convertProviderCaption(playable.stream.captions);
  useSourceAvailability.getState().setStatus(sourceId, "success");
  store.setCaption(null);
  store.setSource(source, captions, startAt);
  store.setSourceId(sourceId);
}

async function toggleAnimeMode(): Promise<void> {
  const state = usePlayerStore.getState();
  const currentMeta = state.meta;
  if (!currentMeta) return;
  const key = metaSwitchKey(currentMeta);
  if (!key) return;
  if (switchState.busy && switchState.metaKey === key) return;
  const targetMode: AnimeMode = isDubAudio(state) ? "sub" : "dub";
  const targetSource = MODE_SOURCE_ID[targetMode];
  clearFailedLabel();

  // A stream that already carries both languages flips instantly in place.
  const targetTrack = state.audioTracks.find((track) => audioTrackMode(track) === targetMode);
  if (state.display && targetTrack && state.display.changeAudioTrack(targetTrack)) return;

  const attempt = ++activeSwitchAttempt;
  const stillCurrent = () => attempt === activeSwitchAttempt && usePlayerStore.getState().meta === currentMeta;
  let timer: number | undefined;
  const fail = () => {
    if (!stillCurrent()) return;
    useSourceAvailability.getState().setStatus(targetSource, "notfound");
    showFailedLabel(targetMode, key);
  };
  setSwitchState({ metaKey: key, busy: true, target: targetMode, failed: null });
  try {
    const loaded = await Promise.race([
      loadAnimeMode(targetMode, currentMeta),
      new Promise<null>((resolve) => {
        timer = window.setTimeout(() => resolve(null), SWITCH_TIMEOUT_MS);
      }),
    ]);
    if (!stillCurrent()) return;
    if (!loaded) {
      fail();
      return;
    }
    applyAnimeMode(loaded.sourceId, loaded.playable, targetMode);
  } catch {
    fail();
  } finally {
    if (timer) window.clearTimeout(timer);
    if (attempt === activeSwitchAttempt && switchState.busy) {
      setSwitchState({ ...switchState, busy: false, target: null });
    }
  }
}

export function DubSubControl() {
  const { t } = useTranslation();
  const meta = usePlayerStore((s) => s.meta);
  const sourceId = usePlayerStore((s) => s.sourceId);
  const source = usePlayerStore((s) => s.source);
  const audioTracks = usePlayerStore((s) => s.audioTracks);
  const currentAudioTrack = usePlayerStore((s) => s.currentAudioTrack);
  const isAnime = useAnimeTitle();
  const switchSnapshot = useSyncExternalStore(subscribeSwitch, getSwitchState, getSwitchState);

  if (!isAnime || !meta) return null;

  const key = metaSwitchKey(meta);
  const switchStatus = switchSnapshot.metaKey === key ? switchSnapshot : idleSwitchState;
  const mode: AnimeMode = isDubAudio({ sourceId, source, audioTracks, currentAudioTrack }) ? "dub" : "sub";
  const target: AnimeMode = mode === "sub" ? "dub" : "sub";
  const subLabel = t("player.animeMode.sub");
  const dubLabel = t("player.animeMode.dub");
  const modeLabel = (value: AnimeMode) => (value === "dub" ? dubLabel : subLabel);
  const failedMode = switchStatus.failed;
  const busyMode = switchStatus.busy ? switchStatus.target : null;
  const targetLabel = modeLabel(target);
  const label = failedMode ? modeLabel(failedMode) : busyMode ? modeLabel(busyMode) : modeLabel(mode);
  const description = failedMode
    ? t("player.animeMode.failed", { mode: modeLabel(failedMode) })
    : busyMode
      ? t("player.animeMode.switching", { mode: modeLabel(busyMode) })
      : t("player.animeMode.switchTo", { mode: targetLabel });

  return (
    <button
      type="button"
      aria-label={description}
      title={description}
      aria-busy={!!busyMode}
      disabled={!!busyMode}
      onClick={() => void toggleAnimeMode()}
      className={`tabbable flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors duration-100 ${
        failedMode ? "border-red-400/70 text-red-300" : "border-utils-divider text-white hover:border-type-secondary"
      } ${busyMode ? "opacity-60" : ""}`}>
      {label}
      {busyMode ? "…" : failedMode ? " ✗" : ""}
    </button>
  );
}
