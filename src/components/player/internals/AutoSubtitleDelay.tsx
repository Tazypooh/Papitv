import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import {
  isWatchPartyRemoteSubtitlesControlled,
  subscribeWatchPartyRemoteSubtitles,
} from "@/backend/watchParty";
import { isDubAudio } from "@/components/player/utils/audioMode";
import { parseSubtitles } from "@/components/player/utils/captions";
import { createDecodeContext, HlsAudioAnalyzer } from "@/components/player/utils/hlsAudioAnalysis";
import { usePlayerStore } from "@/stores/player/store";
import { SubtitleAutoDelayStatus, useSubtitleStore } from "@/stores/subtitles";
import { LivePcmCapture, resamplePcm16k } from "@/utils/audioPcm";
import {
  computeSubtitleSyncDelay,
  SYNC_CLIP_SECONDS,
  SubtitleSyncMatch,
  SyncAudioSource,
} from "@/utils/subtitleSync";

import { replaceVideoElement } from "./videoElementGeneration";

const TICK_MS = 150;
const RESUME_RETRY_MS = 2000;
const RETRY_MS = 5000;
const DIRECT_CLIP_SECONDS = SYNC_CLIP_SECONDS;
const DIRECT_MAX_CAPTURE_GAP_SECONDS = 3.5;

type DirectAudioGraph = {
  capture: LivePcmCapture;
  ctx: AudioContext;
  gain: GainNode;
  processor: ScriptProcessorNode;
  silentGain: GainNode;
  source: MediaElementAudioSourceNode;
  syncVolume: () => void;
  video: HTMLVideoElement;
};

type SyncRunState = {
  inflight: boolean;
  key: string;
  manualAt: number;
  retryAt?: number;
  status: "done" | "failed" | "running";
};

function playbackIsActive(): boolean {
  const video = document.querySelector<HTMLVideoElement>("video");
  return !!video && !video.paused && video.readyState >= 2;
}

function captureSource(capture: LivePcmCapture): SyncAudioSource {
  return {
    async playlistRange() {
      const range = capture.getRange();
      return range ? { end: range.end, endList: false, start: range.start } : null;
    },
    async audioForWindow(windowStart, windowSeconds) {
      return capture.getClip(windowStart, windowSeconds);
    },
  };
}

function isWebKitBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const userAgent = navigator.userAgent ?? "";
  const touchMac = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return (
    /iP(?:hone|ad|od)/i.test(userAgent) ||
    touchMac ||
    (/Safari/i.test(userAgent) && !/Chrome|Chromium|CriOS|FxiOS|Android|Edg|OPR/i.test(userAgent))
  );
}

/**
 * Safari/WebKit plays HLS with its native player, whose audio never reaches a
 * MediaElementAudioSourceNode (the analyser reads silence and the element's
 * own output is routed into it). WebKit's MSE engine has the same limitation,
 * so HLS audio is read from the fetched segments instead.
 */
function isSilentNativeHls(video: HTMLVideoElement): boolean {
  if (!isWebKitBrowser()) return false;
  const src = video.currentSrc || video.src;
  return /\.m3u8(?:[?#]|$)/i.test(src);
}

function proxyCrossOriginPlaylist(url: string): string {
  try {
    const parsed = new URL(url, window.location.href);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url;
    if (parsed.origin === window.location.origin) {
      const destination = parsed.searchParams.get("destination") ?? "";
      if (/\.m3u8(?:[?#]|$)/i.test(destination) && !parsed.searchParams.get("rewrite")) {
        parsed.searchParams.set("rewrite", "m3u8");
      }
      return parsed.toString();
    }
    const proxy = new URL("/stream.m3u8", window.location.origin);
    proxy.searchParams.set("destination", parsed.toString());
    proxy.searchParams.set("rewrite", "m3u8");
    return proxy.toString();
  } catch {
    return url;
  }
}

function playlistUrlForVideo(
  video: HTMLVideoElement | null,
  source: { type: "hls" | "file"; url?: string } | null,
): string | null {
  if (source?.type === "hls" && source.url) return proxyCrossOriginPlaylist(source.url);
  const src = video?.currentSrc || video?.src;
  if (!src) return null;
  if (/\.m3u8(?:[?#]|$)/i.test(src)) return proxyCrossOriginPlaylist(src);
  try {
    const url = new URL(src, window.location.href);
    const destination = url.searchParams.get("destination") ?? "";
    if (!/\.m3u8(?:[?#]|$)/i.test(destination)) return null;
    if (!url.searchParams.get("rewrite")) url.searchParams.set("rewrite", "m3u8");
    return url.toString();
  } catch {
    return null;
  }
}

/** Web Audio silences CORS-cross-origin media, so only route media this origin can read. */
function canRouteElementAudio(video: HTMLVideoElement): boolean {
  const src = video.currentSrc || video.src;
  if (!src) return false;
  try {
    const url = new URL(src, window.location.href);
    if (url.protocol === "blob:" || url.protocol === "data:") return true;
    return url.origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Runs automatic subtitle timing against the player's audio. HLS streams are
 * decoded from their own segments (works on every browser and starts before
 * playback); direct files are captured live from the element through Web
 * Audio. Both send short PCM clips to the speech-to-text API so the spoken
 * words can be matched against the subtitle script.
 */
export function AutoSubtitleDelay() {
  const autoDelay = useSubtitleStore((s) => s.autoDelay);
  const remoteControlled = useSyncExternalStore(
    subscribeWatchPartyRemoteSubtitles,
    isWatchPartyRemoteSubtitlesControlled,
  );
  const selectedCaption = usePlayerStore((s) => s.caption.selected);
  const srtData = selectedCaption?.srtData;
  const language = selectedCaption?.language;
  const captionId = selectedCaption?.id;

  const ctxRef = useRef<AudioContext | null>(null);
  const graphRef = useRef<DirectAudioGraph | null>(null);
  const analyzerRef = useRef<{ analyzer: HlsAudioAnalyzer; sourceUrl: string } | null>(null);
  const failedVideoRef = useRef<HTMLVideoElement | null>(null);
  const keyRef = useRef<string>("");
  const sourceKeyRef = useRef<string>("");
  const selectedRef = useRef<typeof selectedCaption>(null);
  const lastManualAtRef = useRef(0);
  const manualOverrideKeyRef = useRef<string | null>(null);
  const wordSyncRef = useRef<SyncRunState | null>(null);
  const wordSyncRunRef = useRef(0);

  const teardownGraph = useCallback(() => {
    const graph = graphRef.current;
    if (!graph) return;
    graphRef.current = null;
    try {
      graph.video.removeEventListener("volumechange", graph.syncVolume);
    } catch {
      // The element may already be gone.
    }
    try {
      graph.processor.onaudioprocess = null;
      graph.source.disconnect();
      graph.gain.disconnect();
      graph.processor.disconnect();
      graph.silentGain.disconnect();
    } catch {
      // Disconnecting a node that was never wired is harmless.
    }
  }, []);

  const ensureContext = useCallback((): AudioContext | null => {
    if (ctxRef.current) return ctxRef.current;
    try {
      const AudioCtor =
        window.AudioContext ??
        (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      ctxRef.current = new AudioCtor();
      return ctxRef.current;
    } catch {
      return null;
    }
  }, []);

  const attachGraph = useCallback(
    (video: HTMLVideoElement, ctx: AudioContext): DirectAudioGraph | null => {
      const current = graphRef.current;
      if (current?.video === video) return current;
      teardownGraph();
      if (failedVideoRef.current === video) return null;
      if (!canRouteElementAudio(video)) return null;
      try {
        const source = ctx.createMediaElementSource(video);
        const gain = ctx.createGain();
        const syncVolume = () => {
          // Routing a media element through Web Audio bypasses its own volume
          // and mute controls on some browsers; mirror them on the gain node.
          const volume = video.muted ? 0 : video.volume;
          gain.gain.value = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1;
        };
        syncVolume();
        video.addEventListener("volumechange", syncVolume);
        source.connect(gain);
        gain.connect(ctx.destination);
        const capture = new LivePcmCapture();
        const processor = ctx.createScriptProcessor(4096, 2, 1);
        const silentGain = ctx.createGain();
        silentGain.gain.value = 0;
        processor.onaudioprocess = (event) => {
          if (video.paused) return;
          const store = useSubtitleStore.getState();
          if (!store.autoDelay || isWatchPartyRemoteSubtitlesControlled()) return;
          if (manualOverrideKeyRef.current) return;
          if (wordSyncRef.current?.status === "done") return;
          const input = event.inputBuffer;
          const channels = input.numberOfChannels;
          const frames = input.length;
          if (channels === 0 || frames === 0) return;
          const first = input.getChannelData(0);
          let mono: Float32Array;
          if (channels > 1) {
            mono = new Float32Array(frames);
            const second = input.getChannelData(1);
            for (let index = 0; index < frames; index += 1) {
              mono[index] = ((first[index] ?? 0) + (second[index] ?? 0)) * 0.5;
            }
          } else {
            mono = new Float32Array(first);
          }
          const duration = frames / ctx.sampleRate;
          const mediaStart = Math.max(0, video.currentTime - duration * 0.5);
          capture.addChunk(mediaStart, resamplePcm16k(mono, ctx.sampleRate));
        };
        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(ctx.destination);
        graphRef.current = {
          capture,
          ctx,
          gain,
          processor,
          silentGain,
          source,
          syncVolume,
          video,
        };
        return graphRef.current;
      } catch {
        failedVideoRef.current = video;
        return null;
      }
    },
    [teardownGraph],
  );

  // Audio capture needs a running AudioContext; create or resume it inside a
  // real tap. iOS WebKit starts it suspended and can interrupt it, so every tap
  // (the play button included) is a chance to bring it back.
  useEffect(() => {
    if (!autoDelay) return;
    const activate = () => {
      const ctx = ensureContext();
      if (!ctx) return;
      if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
    };
    window.addEventListener("pointerdown", activate);
    window.addEventListener("pointerup", activate);
    window.addEventListener("touchstart", activate, { passive: true });
    window.addEventListener("touchend", activate);
    window.addEventListener("click", activate);
    window.addEventListener("keydown", activate);
    return () => {
      window.removeEventListener("pointerdown", activate);
      window.removeEventListener("pointerup", activate);
      window.removeEventListener("touchstart", activate);
      window.removeEventListener("touchend", activate);
      window.removeEventListener("click", activate);
      window.removeEventListener("keydown", activate);
    };
  }, [autoDelay, ensureContext]);

  useEffect(() => {
    return () => {
      teardownGraph();
      analyzerRef.current = null;
      wordSyncRunRef.current += 1;
      wordSyncRef.current = null;
      const ctx = ctxRef.current;
      ctxRef.current = null;
      if (ctx) void ctx.close().catch(() => undefined);
    };
  }, [teardownGraph]);

  useEffect(() => {
    if (!autoDelay || !srtData || remoteControlled) {
      if (!autoDelay || remoteControlled) {
        wordSyncRunRef.current += 1;
        wordSyncRef.current = null;
        manualOverrideKeyRef.current = null;
      }
      const store = useSubtitleStore.getState();
      if (store.autoDelayStatus !== "idle") store.setAutoDelayStatus("idle");
      return;
    }

    const key = `${captionId ?? ""}:${language ?? ""}`;
    const previousKey = keyRef.current;
    const reSelected = previousKey !== "" && previousKey === key && selectedRef.current !== selectedCaption;
    selectedRef.current = selectedCaption;
    if (previousKey !== key || reSelected) {
      keyRef.current = key;
      wordSyncRunRef.current += 1;
      wordSyncRef.current = null;
      manualOverrideKeyRef.current = null;
      const store = useSubtitleStore.getState();
      if (previousKey || reSelected) {
        // A different subtitle track (or tapping the same one again) has its
        // own timing; clear the old adjustment and let the cached audio produce
        // the new one right away.
        useSubtitleStore.setState({ autoDelayLast: null, delayManualAt: 0 });
        if (store.delay !== 0) store.setAutoDelayValue(0);
        graphRef.current?.capture.clear();
      } else if (store.autoDelayLast) {
        store.setAutoDelayLast(null);
      }
    }
    // Old manual timestamps restored from storage are not new adjustments.
    lastManualAtRef.current = useSubtitleStore.getState().delayManualAt;

    let cancelled = false;
    let resumeAttemptAt = 0;
    let status: SubtitleAutoDelayStatus | null = null;
    const reportStatus = (next: SubtitleAutoDelayStatus) => {
      if (status === next) return;
      status = next;
      const store = useSubtitleStore.getState();
      if (store.autoDelayStatus !== next) store.setAutoDelayStatus(next);
    };
    let cues: Array<{ end: number; start: number; text: string }> | null = null;
    const parseCues = () => {
      if (cues) return cues;
      try {
        cues = parseSubtitles(srtData, language).map(({ start, end, content }) => ({
          end: end / 1000,
          start: start / 1000,
          text: content ?? "",
        }));
      } catch {
        cues = [];
      }
      return cues;
    };
    const getPreferredLanguage = () => {
      const player = usePlayerStore.getState();
      const currentLanguage = player.currentAudioTrack?.language;
      if (currentLanguage) return currentLanguage;
      return isDubAudio({
        sourceId: player.sourceId,
        source: player.source,
        audioTracks: player.audioTracks,
        currentAudioTrack: player.currentAudioTrack,
      })
        ? "en"
        : player.meta?.originalLanguage || "en";
    };
    const markFailed = (wordKey: string) => {
      if (cancelled) return;
      const state = wordSyncRef.current;
      if (!state || state.key !== wordKey || state.status !== "running") return;
      wordSyncRef.current = {
        ...state,
        inflight: false,
        retryAt: Date.now() + RETRY_MS,
        status: "failed",
      };
      reportStatus(playbackIsActive() ? "unsupported" : "idle");
    };

    const applyMatch = (wordKey: string, match: SubtitleSyncMatch) => {
      if (cancelled) return;
      const state = wordSyncRef.current;
      if (!state || state.key !== wordKey) return;
      const store = useSubtitleStore.getState();
      if (manualOverrideKeyRef.current === wordKey || store.delayManualAt !== state.manualAt) return;
      const tolerance = Math.abs(store.delay) < 0.06 ? 0.15 : 0.06;
      const within = Math.abs(match.delay - store.delay) <= tolerance;
      const finalDelay = within ? store.delay : match.delay;
      if (!within) store.setAutoDelayValue(finalDelay);
      useSubtitleStore.getState().setAutoDelayLast({
        confidence: match.confidence,
        delay: finalDelay,
        synced: true,
      });
      wordSyncRef.current = { ...state, inflight: false, status: "done" };
      reportStatus("listening");
    };

    const startSync = (
      wordKey: string,
      source: SyncAudioSource,
      hintTime: number | undefined,
      allowSingle: boolean,
    ) => {
      const runId = wordSyncRunRef.current + 1;
      wordSyncRunRef.current = runId;
      const manualAt = useSubtitleStore.getState().delayManualAt;
      wordSyncRef.current = { inflight: true, key: wordKey, manualAt, status: "running" };
      const preferredLanguage = getPreferredLanguage();
      void (async () => {
        try {
          const match = await computeSubtitleSyncDelay(
            source,
            parseCues(),
            preferredLanguage,
            () => cancelled || wordSyncRunRef.current !== runId,
            hintTime,
            allowSingle,
          );
          if (cancelled || wordSyncRunRef.current !== runId || wordSyncRef.current?.key !== wordKey) return;
          if (match) applyMatch(wordKey, match);
          else markFailed(wordKey);
        } catch {
          if (!cancelled && wordSyncRunRef.current === runId) markFailed(wordKey);
        }
      })();
    };

    const timer = window.setInterval(() => {
      if (cancelled) return;
      const video = document.querySelector<HTMLVideoElement>("video");
      let subtitleState = useSubtitleStore.getState();
      const source = usePlayerStore.getState().source;
      const hlsPlaylistUrl = playlistUrlForVideo(video, source);
      const sourceIdentity = (source as { url?: string } | null)?.url ?? video?.currentSrc ?? video?.src ?? "";
      const sourceKey = hlsPlaylistUrl ? `hls:${hlsPlaylistUrl}` : source ? `file:${sourceIdentity}` : "";
      if (sourceKeyRef.current && sourceKeyRef.current !== sourceKey) {
        // New episode or source: drop the previous sync and start clean so the
        // first reading for the new stream is applied straight away.
        wordSyncRunRef.current += 1;
        wordSyncRef.current = null;
        manualOverrideKeyRef.current = null;
        lastManualAtRef.current = 0;
        graphRef.current?.capture.clear();
        useSubtitleStore.setState({ autoDelayLast: null, delayManualAt: 0 });
        const store = useSubtitleStore.getState();
        if (store.delay !== 0) store.setAutoDelayValue(0);
        subtitleState = useSubtitleStore.getState();
      }
      sourceKeyRef.current = sourceKey;
      const wordKey = `${sourceKey}|${key}`;

      if (subtitleState.delayManualAt !== lastManualAtRef.current) {
        const manualChanged = subtitleState.delayManualAt > 0;
        lastManualAtRef.current = subtitleState.delayManualAt;
        if (manualChanged) {
          // A manual adjustment (the quick buttons or the slider) is respected
          // for the rest of this source and subtitle track. Existing decoded
          // audio is dropped so it cannot drag the manual value back.
          wordSyncRunRef.current += 1;
          wordSyncRef.current = null;
          manualOverrideKeyRef.current = wordKey;
          graphRef.current?.capture.clear();
          useSubtitleStore.getState().setAutoDelayLast(null);
        }
      }

      const playbackActive = !!video && !video.paused && video.readyState >= 2;
      if (manualOverrideKeyRef.current === wordKey) {
        reportStatus(playbackActive ? "manual" : "idle");
        return;
      }

      if (hlsPlaylistUrl) {
        if (graphRef.current && video && graphRef.current.video === video) {
          // The element moved on to an HLS stream; Web Audio would mute it.
          // Re-create the video element so its direct audio comes back.
          const resumeAt = Number.isFinite(video.currentTime) ? video.currentTime : 0;
          teardownGraph();
          const player = usePlayerStore.getState();
          if (player.source) player.redisplaySource(resumeAt);
          replaceVideoElement();
          reportStatus("listening");
          return;
        }
        let cached = analyzerRef.current;
        if (!cached || cached.sourceUrl !== hlsPlaylistUrl) {
          const analyzer = new HlsAudioAnalyzer(hlsPlaylistUrl, {
            createContext: () => createDecodeContext(),
          });
          cached = { analyzer, sourceUrl: hlsPlaylistUrl };
          analyzerRef.current = cached;
        }
        let state = wordSyncRef.current;
        if (!state || state.key !== wordKey) {
          startSync(
            wordKey,
            cached.analyzer,
            playbackActive && video ? video.currentTime : undefined,
            false,
          );
          state = wordSyncRef.current;
        }
        if (state?.status === "running") {
          reportStatus(playbackActive ? "matching" : "idle");
          return;
        }
        if (state?.status === "done") {
          reportStatus(playbackActive ? "listening" : "idle");
          return;
        }
        if (state?.status === "failed") {
          if (playbackActive && Date.now() >= (state.retryAt ?? 0)) {
            startSync(wordKey, cached.analyzer, video?.currentTime, false);
            reportStatus("matching");
            return;
          }
          reportStatus(playbackActive ? "unsupported" : "idle");
          return;
        }
        reportStatus(playbackActive ? "listening" : "idle");
        return;
      }

      if (!video || video.paused || video.readyState < 2) {
        reportStatus("idle");
        return;
      }
      if (isSilentNativeHls(video) || !canRouteElementAudio(video)) {
        reportStatus("unsupported");
        return;
      }
      if (wordSyncRef.current?.status === "done") {
        reportStatus("listening");
        return;
      }
      if (graphRef.current && graphRef.current.video !== video) teardownGraph();
      let graph = graphRef.current;
      if (!graph) {
        const ctx = ctxRef.current ?? ensureContext();
        if (!ctx) {
          reportStatus("idle");
          return;
        }
        if (ctx.state !== "running") {
          if (Date.now() - resumeAttemptAt > RESUME_RETRY_MS) {
            resumeAttemptAt = Date.now();
            void ctx.resume().catch(() => undefined);
          }
          reportStatus("idle");
          return;
        }
        graph = attachGraph(video, ctx);
        if (!graph) {
          reportStatus("unsupported");
          return;
        }
      }
      if (graph.ctx.state !== "running") {
        if (Date.now() - resumeAttemptAt > RESUME_RETRY_MS) {
          resumeAttemptAt = Date.now();
          void graph.ctx.resume().catch(() => undefined);
        }
        reportStatus("idle");
        return;
      }
      graph.syncVolume();
      let state = wordSyncRef.current;
      if (!state || state.key !== wordKey) {
        state = {
          inflight: false,
          key: wordKey,
          manualAt: subtitleState.delayManualAt,
          status: "running",
        };
        wordSyncRef.current = state;
      }
      if (state.status === "done") {
        reportStatus("listening");
        return;
      }
      if (state.status === "failed") {
        if (Date.now() >= (state.retryAt ?? 0)) {
          state = {
            ...state,
            inflight: false,
            retryAt: undefined,
            status: "running",
          };
          wordSyncRef.current = state;
        } else {
          reportStatus("unsupported");
          return;
        }
      }
      if (state.inflight) {
        reportStatus("matching");
        return;
      }
      const range = graph.capture.getRange();
      if (
        !range ||
        range.end - range.start < DIRECT_CLIP_SECONDS + 0.5 ||
        Math.abs(range.end - video.currentTime) > DIRECT_MAX_CAPTURE_GAP_SECONDS
      ) {
        reportStatus("listening");
        return;
      }
      const sourceObj = captureSource(graph.capture);
      startSync(wordKey, sourceObj, video.currentTime, true);
      reportStatus("matching");
    }, TICK_MS);

    return () => {
      cancelled = true;
      wordSyncRunRef.current += 1;
      if (wordSyncRef.current?.status === "running") wordSyncRef.current = null;
      window.clearInterval(timer);
    };
  }, [autoDelay, remoteControlled, selectedCaption, captionId, language, srtData, attachGraph, ensureContext, teardownGraph]);

  return null;
}
