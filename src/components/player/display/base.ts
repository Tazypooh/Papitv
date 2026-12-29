import fscreen from "fscreen";
import Hls, { Level } from "hls.js";

import { RULE_IDS, isExtensionActiveCached, setDomainRule } from "@/backend/extension/messaging";
import { AudioPreference, DisplayInterface, DisplayInterfaceEvents, DisplayMeta } from "@/components/player/display/displayInterface";
import { handleBuffered } from "@/components/player/utils/handleBuffered";
import { getMediaErrorDetails } from "@/components/player/utils/mediaErrorDetails";
import { isEnglishAudioTrack, isEnglishLanguage, isKnownLanguageCode, normalizeLanguageCode } from "@/utils/language";
import { AudioTrack, CaptionListItem } from "@/stores/player/slices/source";
import { LoadableSource, SourceQuality, getPreferredQuality } from "@/stores/player/utils/qualities";
import { processCdnLink } from "@/utils/cdn";
import {
  canChangeVolume,
  canFullscreenAnyElement,
  canPictureInPicture,
  canPlayHlsNatively,
  canWebkitFullscreen,
  canWebkitPictureInPicture,
} from "@/utils/detectFeatures";
import { makeEmitter } from "@/utils/events";

const levelConversionMap: Record<number, SourceQuality> = {
  360: "360",
  1080: "1080",
  720: "720",
  480: "480",
};

function hlsLevelToQuality(level?: Level): SourceQuality | null {
  return levelConversionMap[level?.height ?? 0] ?? null;
}

function qualityToHlsLevel(quality: SourceQuality): number | null {
  const found = Object.entries(levelConversionMap).find((entry) => entry[1] === quality);
  return found ? +found[0] : null;
}

function hlsLevelsToQualities(levels: Level[]): SourceQuality[] {
  return levels.map((v) => hlsLevelToQuality(v)).filter((v): v is SourceQuality => !!v);
}

type NativeAudioTrack = { id?: string; language?: string; label?: string; enabled: boolean };

function readNativeAudioTracks(vid: HTMLVideoElement | null): NativeAudioTrack[] {
  if (!vid) return [];
  const tracks = (vid as HTMLVideoElement & { audioTracks?: ArrayLike<NativeAudioTrack> }).audioTracks;
  return tracks ? Array.from(tracks) : [];
}

function toDisplayAudioTrack(id: string, language: string | undefined, label: string | undefined, fallbackLanguage?: string): AudioTrack {
  const declared = language?.trim();
  const name = label?.trim();
  if (isEnglishAudioTrack(declared, name)) {
    return { id, label: name || declared || "", language: isEnglishLanguage(declared) ? declared! : "en" };
  }
  if (declared && isKnownLanguageCode(declared)) return { id, label: name || declared, language: declared };
  if (name && isKnownLanguageCode(name)) return { id, label: name, language: name };
  const fallback = fallbackLanguage?.trim();
  if (fallback && isKnownLanguageCode(fallback)) return { id, label: name || declared || "", language: fallback };
  return { id, label: name || declared || "", language: "unknown" };
}

const STARTUP_WATCHDOG_MS = 15000;
// When the user has just tapped play, fail over much sooner than the passive start timeout.
const TAP_START_WATCHDOG_MS = 8000;

export function makeVideoElementDisplayInterface(): DisplayInterface {
  const { emit, on, off } = makeEmitter<DisplayInterfaceEvents>();
  let source: LoadableSource | null = null;
  let hls: Hls | null = null;
  let videoElement: HTMLVideoElement | null = null;
  let containerElement: HTMLElement | null = null;
  let isFullscreen = false;
  let isPausedBeforeSeeking = false;
  let isSeeking = false;
  let startAt = 0;
  let automaticQuality = false;
  let preferenceQuality: SourceQuality | null = null;
  let lastVolume = 1;
  let airplayAvailabilityListener: EventListener | null = null;
  let nativeAudioVerificationListener: EventListener | null = null;
  let nativeFallbackTimer: number | null = null;
  let nativeFallbackVid: HTMLVideoElement | null = null;
  let nativeErrorListener: EventListener | null = null;
  let nativeFallbackPending = false;
  let videoListenerController: AbortController | null = null;
  let audioVerificationFailed = false;
  let audioVerificationPending = false;
  let audioPreference: AudioPreference | null = null;
  let meta: DisplayMeta | null = null;
  let networkRecoveries = 0;
  let mediaRecoveries = 0;
  let stallWatchdogTimer: number | null = null;
  let stallRecoveries = 0;
  let lastProgressAt = 0;
  let loadingGuardTimer: number | null = null;
  let startupWatchdogTimer: number | null = null;
  let wantsPlay = false;
  let playRetryCount = 0;
  let fullscreenFallbackTimer: number | null = null;

  function enterPseudoFullscreen() {
    isFullscreen = true;
    emit("fullscreen", true);
    emit("needstrack", false);
    if (containerElement) containerElement.classList.add("player-pseudo-fullscreen");
    document.documentElement.classList.add("player-pseudo-fullscreen-active");
  }

  function requestPlayback(vid: HTMLVideoElement) {
    // Do not trust `vid.paused` here: a rejected autoplay attempt can leave the
    // element reporting paused=false with nothing playing, and skipping the
    // call then makes the play button look dead.
    armStartupWatchdog();
    let attempt: Promise<void> | undefined;
    try {
      attempt = vid.play();
    } catch {
      clearStartupWatchdog();
      clearLoadingGuard();
      emit("loading", false);
      return;
    }
    if (!attempt?.catch) return;
    attempt.catch(() => {
      clearStartupWatchdog();
      clearLoadingGuard();
      emit("loading", false);
      if (!wantsPlay || videoElement !== vid || playRetryCount >= 4) return;
      playRetryCount += 1;
      window.setTimeout(() => {
        if (wantsPlay && videoElement === vid) requestPlayback(vid);
      }, 250 * playRetryCount);
    });
  }

  function clearStartupWatchdog() {
    if (startupWatchdogTimer !== null) {
      window.clearTimeout(startupWatchdogTimer);
      startupWatchdogTimer = null;
    }
  }

  // A source that never starts (dead upstream, stream stuck behind the proxy)
  // must not leave the spinner running forever: after a while without playback
  // it is reported as failed so the player can move to the next working source.
  function armStartupWatchdog(timeoutMs: number = STARTUP_WATCHDOG_MS) {
    if (startupWatchdogTimer !== null) return;
    startupWatchdogTimer = window.setTimeout(() => {
      startupWatchdogTimer = null;
      const vid = videoElement;
      if (!vid || !source || audioVerificationFailed) return;
      // A page in the background pauses media and may defer play requests;
      // only a visible player that refuses to start is the stream's fault.
      if (document.visibilityState === "hidden") {
        armStartupWatchdog(4000);
        return;
      }
      if (!vid.paused && vid.readyState >= 3) return;
      // Media that loaded and can play is only waiting for a tap (or was paused
      // in the background) — a stream that keeps the player spinning never gets
      // this far, so do not call it dead and jump to another source.
      if (vid.readyState >= 3) {
        clearLoadingGuard();
        emit("loading", false);
        return;
      }
      clearLoadingGuard();
      emit("loading", false);
      emit("error", {
        errorName: "PlaybackStalled",
        key: "playback-stalled",
        message: "The stream did not start in time.",
        type: "htmlvideo",
      });
    }, timeoutMs);
  }

  function clearLoadingGuard() {
    if (loadingGuardTimer !== null) {
      window.clearTimeout(loadingGuardTimer);
      loadingGuardTimer = null;
    }
  }

  // If the browser never reports metadata/canplay, stop the spinner after a
  // while so the play button can appear and a tap can retry the stream.
  function armLoadingGuard() {
    clearLoadingGuard();
    loadingGuardTimer = window.setTimeout(() => {
      loadingGuardTimer = null;
      emit("loading", false);
    }, 10000);
  }

  function clearStallWatchdog() {
    if (stallWatchdogTimer !== null) {
      window.clearInterval(stallWatchdogTimer);
      stallWatchdogTimer = null;
    }
  }

  function clearNativeFallback() {
    nativeFallbackPending = false;
    if (nativeFallbackTimer !== null) {
      window.clearTimeout(nativeFallbackTimer);
      nativeFallbackTimer = null;
    }
    if (nativeErrorListener && nativeFallbackVid) {
      nativeFallbackVid.removeEventListener("error", nativeErrorListener);
    }
    nativeErrorListener = null;
    nativeFallbackVid = null;
  }

  /**
   * Keeps an eye on the playhead: when the browser runs out of buffer and hls.js
   * stops feeding it, nudge it back instead of letting the spinner run forever.
   * Native streams get the source rebuilt at the current position instead.
   */
  function startStallWatchdog() {
    clearStallWatchdog();
    lastProgressAt = Date.now();
    stallRecoveries = 0;
    stallWatchdogTimer = window.setInterval(() => {
      const vid = videoElement;
      if (!vid || vid.paused || vid.ended || isSeeking) {
        lastProgressAt = Date.now();
        return;
      }
      if (vid.readyState >= 3) {
        lastProgressAt = Date.now();
        stallRecoveries = 0;
        return;
      }
      if (Date.now() - lastProgressAt < 8000) return;
      lastProgressAt = Date.now();
      stallRecoveries += 1;
      emit("loading", true);
      if (stallRecoveries >= 6) {
        clearStallWatchdog();
        clearStartupWatchdog();
        clearLoadingGuard();
        emit("loading", false);
        emit("error", {
          errorName: "PlaybackStalled",
          key: "playback-stalled",
          message: "Playback stalled while loading the stream.",
          type: hls ? "hls" : "htmlvideo",
        });
        return;
      }
      if (hls) {
        // Alternate between restarting the fragment loader and resetting the decoder.
        if (stallRecoveries % 2 === 1) hls.startLoad();
        else hls.recoverMediaError();
        return;
      }
      if (!source) return;
      // Native playback: reload the same stream from where it stopped so the
      // element asks the server again instead of waiting on a dead request.
      const resumeAt = Number.isFinite(vid.currentTime) && vid.currentTime > 0 ? vid.currentTime : startAt;
      startAt = resumeAt;
      const recoveries = stallRecoveries;
      setupSource(vid, source);
      attachVideoElementListeners(vid);
      armLoadingGuard();
      startStallWatchdog();
      stallRecoveries = recoveries;
      requestPlayback(vid);
    }, 4000);
  }

  function failAudioVerification() {
    if (audioVerificationFailed) return;
    audioVerificationFailed = true;
    audioVerificationPending = false;
    wantsPlay = false;
    clearStartupWatchdog();
    clearLoadingGuard();
    hls?.stopLoad();
    videoElement?.pause();
    emit("loading", false);
    emit("error", {
      errorName: "AudioLanguageUnavailable",
      key: "unverified-audio-language",
      message: "No verified English audio is available.",
      type: "global",
    });
  }

  const subtitleTrackPromises = new Map<string, () => void>();
  // Casters such as Web Video Caster only notice a stream when an .m3u8
  // request happens, and their "video found" prompt vanishes as soon as
  // hls.js stops asking for the manifest. Re-request it while playing so the
  // prompt keeps coming back and can be tapped whenever.
  const CAST_KEEP_ALIVE_MS = 5000;
  let castKeepAliveTimer: number | null = null;
  let castKeepAliveUrl: string | null = null;
  let castKeepAliveCounter = 0;

  function stopCastKeepAlive() {
    if (castKeepAliveTimer !== null) {
      window.clearInterval(castKeepAliveTimer);
      castKeepAliveTimer = null;
    }
    castKeepAliveUrl = null;
  }

  function startCastKeepAlive(url: string) {
    stopCastKeepAlive();
    castKeepAliveUrl = url;
    castKeepAliveTimer = window.setInterval(() => {
      if (!castKeepAliveUrl) return;
      castKeepAliveCounter += 1;
      let requestUrl = castKeepAliveUrl;
      try {
        const parsed = new URL(castKeepAliveUrl);
        parsed.searchParams.set("wvc", String(castKeepAliveCounter));
        requestUrl = parsed.toString();
      } catch {
        // Not an absolute url, request it as-is.
      }
      fetch(requestUrl, { cache: "no-store", credentials: "same-origin" }).catch(() => undefined);
    }, CAST_KEEP_ALIVE_MS);
  }

  function readHlsCaptionList(): CaptionListItem[] {
    return (
      hls?.subtitleTracks
        .filter((track) => isEnglishLanguage(track.lang) || isEnglishLanguage(track.name))
        .map((track) => ({
          id: track.id.toString(),
          language: isEnglishLanguage(track.lang) ? (track.lang ?? "en") : "en",
          url: track.url,
          needsProxy: false,
          hls: true,
        })) ?? []
    );
  }

  function reportLevels() {
    if (!hls) return;
    const levels = hls.levels;
    const convertedLevels = levels.map((v) => hlsLevelToQuality(v)).filter((v): v is SourceQuality => !!v);
    emit("qualities", convertedLevels);
  }

  function originalLanguage(): string | undefined {
    const original = meta?.originalLanguage?.trim();
    return original && isKnownLanguageCode(original) ? original : undefined;
  }

  // The user's explicit sub choice: original audio even when an English track exists.
  function prefersOriginalAudio(): boolean {
    return audioPreference === "original";
  }

  // Non-English originals may fall back to their own audio (anime sub) unless
  // the user explicitly asked for an English dub.
  function allowsOwnLanguageAudio(): boolean {
    if (audioPreference === "original") return true;
    if (audioPreference === "en") return false;
    const original = originalLanguage();
    return !!original && !isEnglishLanguage(original);
  }

  // The audio we know a track carries even when the player does not label it.
  function fallbackAudioLanguage(): string | undefined {
    const proof = source?.audioProof;
    if (proof?.primaryLanguage) return normalizeLanguageCode(proof.primaryLanguage) ?? undefined;
    if (proof?.language === "en") return "en";
    const verified = proof?.tracks.find((track) => isKnownLanguageCode(track.language));
    if (verified) return isEnglishLanguage(verified.language) ? "en" : verified.language.trim();
    const original = originalLanguage();
    if (original) return isEnglishLanguage(original) ? "en" : original;
    return undefined;
  }

  function reportAudioTracks(audioTracksSettled = false) {
    if (!hls || !source || audioVerificationFailed) return;
    const audioTracks = hls.audioTracks;
    if (source.audioProof.tracks.length > 0 && audioTracks.length === 0) {
      if (audioTracksSettled) failAudioVerification();
      return;
    }
    const detectedPrimary = source.audioProof.primaryLanguage
      ? normalizeLanguageCode(source.audioProof.primaryLanguage)
      : null;
    if (audioPreference === "en" && detectedPrimary && detectedPrimary !== "en") {
      failAudioVerification();
      return;
    }

    const isEnglishTrack = (track: (typeof audioTracks)[number]) => isEnglishAudioTrack(track.lang, track.name);
    const englishTracks = audioTracks.filter(isEnglishTrack);
    // A track with no language or title label cannot be proven foreign; only
    // reject when every track on offer is labelled as a non-English language.
    const unlabeledTracks = audioTracks.filter((track) => !isEnglishTrack(track) && !isKnownLanguageCode(track.lang) && !isKnownLanguageCode(track.name));
    if (audioTracks.length > 0 && englishTracks.length === 0 && unlabeledTracks.length === 0 && !allowsOwnLanguageAudio()) {
      failAudioVerification();
      return;
    }
    const foreignTracks = audioTracks.filter((track) => !isEnglishTrack(track));
    const currentTrack = audioTracks[hls.audioTrack ?? 0];
    let selectedTrack: (typeof audioTracks)[number] | undefined;
    if (prefersOriginalAudio()) {
      selectedTrack = currentTrack && !isEnglishTrack(currentTrack) ? currentTrack : (foreignTracks[0] ?? unlabeledTracks[0] ?? englishTracks[0]);
    } else if (englishTracks.length > 0) {
      selectedTrack = currentTrack && isEnglishTrack(currentTrack) ? currentTrack : englishTracks[0];
    } else if (detectedPrimary) {
      selectedTrack =
        audioTracks.find((track) => normalizeLanguageCode(track.lang) === detectedPrimary) ??
        unlabeledTracks[0] ??
        foreignTracks[0] ??
        englishTracks[0];
    } else {
      selectedTrack = currentTrack && isEnglishTrack(currentTrack) ? currentTrack : (englishTracks[0] ?? unlabeledTracks[0] ?? foreignTracks[0]);
    }

    if (selectedTrack) {
      const selectedIndex = audioTracks.indexOf(selectedTrack);
      if (hls.audioTrack !== selectedIndex) hls.audioTrack = selectedIndex;
    }
    if (selectedTrack || source.audioProof.tracks.length === 0) {
      audioVerificationPending = false;
      if (videoElement) videoElement.muted = lastVolume === 0;
    }

    const fallback = fallbackAudioLanguage();
    const emittedTracks = audioTracks.map((track) => toDisplayAudioTrack(track.id.toString(), track.lang, track.name, fallback));
    emit("audiotracks", emittedTracks);
    if (selectedTrack) {
      const selectedIndex = audioTracks.indexOf(selectedTrack);
      if (selectedIndex !== -1) emit("changedaudiotrack", emittedTracks[selectedIndex]);
    }
  }

  function reportNativeAudioTracks(selectPreferred: boolean) {
    const tracks = readNativeAudioTracks(videoElement);
    if (tracks.length === 0) return;
    const isEnglish = (track: NativeAudioTrack) => isEnglishAudioTrack(track.language, track.label);
    const englishTracks = tracks.filter(isEnglish);
    const foreignTracks = tracks.filter((track) => !isEnglish(track));
    let selectedTrack = tracks.find((track) => track.enabled);
    if (selectPreferred) {
      if (prefersOriginalAudio()) {
        selectedTrack = selectedTrack && !isEnglish(selectedTrack) ? selectedTrack : (foreignTracks[0] ?? englishTracks[0] ?? selectedTrack);
      } else if (englishTracks.length > 0) {
        selectedTrack = selectedTrack && englishTracks.includes(selectedTrack) ? selectedTrack : englishTracks[0];
      } else {
        selectedTrack = selectedTrack ?? tracks[0];
      }
      tracks.forEach((track) => {
        track.enabled = track === selectedTrack;
      });
    }
    const fallback = fallbackAudioLanguage();
    const emittedTracks = tracks.map((track, index) => toDisplayAudioTrack(String(index), track.language, track.label, fallback));
    emit("audiotracks", emittedTracks);
    if (selectedTrack) {
      const selectedIndex = tracks.indexOf(selectedTrack);
      if (selectedIndex !== -1) emit("changedaudiotrack", emittedTracks[selectedIndex]);
    }
  }

  function setupQualityForHls() {
    if (videoElement && canPlayHlsNatively(videoElement)) {
      return; // nothing to change
    }

    if (!hls) return;
    if (!automaticQuality) {
      const qualities = hlsLevelsToQualities(hls.levels);
      const availableQuality = getPreferredQuality(qualities, {
        lastChosenQuality: preferenceQuality,
        automaticQuality,
      });
      if (availableQuality) {
        const levelIndex = hls.levels.findIndex((v) => v.height === qualityToHlsLevel(availableQuality));
        if (levelIndex !== -1) {
          hls.currentLevel = levelIndex;
          hls.loadLevel = levelIndex;
        }
      }
    } else {
      hls.currentLevel = -1;
      hls.loadLevel = -1;
    }
    const quality = hlsLevelToQuality(hls.levels[hls.currentLevel]);
    emit("changedquality", quality);
  }

  function setupSource(vid: HTMLVideoElement, src: LoadableSource) {
    if (hls) {
      const previousHls = hls;
      hls = null;
      previousHls.destroy();
    }
    stopCastKeepAlive();
    clearStallWatchdog();
    clearNativeFallback();
    networkRecoveries = 0;
    mediaRecoveries = 0;
    audioVerificationFailed = false;
    audioVerificationPending = false;
    if (nativeAudioVerificationListener) {
      vid.removeEventListener("loadedmetadata", nativeAudioVerificationListener);
      nativeAudioVerificationListener = null;
    }
    if (src.type === "hls") {
      audioVerificationPending = true;
      if (canPlayHlsNatively(vid)) {
        vid.muted = true;
        let nativeReady = false;
        const fallbackToHlsJs = () => {
          if (nativeReady || hls || videoElement !== vid || source !== src) return;
          // hls.js on WebKit that only exposes ManagedMediaSource (iOS Safari,
          // iOS WebViews) attaches through a blob <source> that often never
          // starts; the native HLS player is the reliable path there.
          if (!Hls.isSupported() || typeof MediaSource === "undefined") return;
          clearNativeFallback();
          if (nativeAudioVerificationListener) {
            vid.removeEventListener("loadedmetadata", nativeAudioVerificationListener);
            nativeAudioVerificationListener = null;
          }
          try {
            startHlsJs(vid, src);
          } catch {
            // keep whatever the native player can still do
          }
        };
        nativeAudioVerificationListener = () => {
          nativeReady = true;
          clearNativeFallback();
          try {
            const tracks = readNativeAudioTracks(vid);
            const detectedPrimary = source?.audioProof.primaryLanguage
              ? normalizeLanguageCode(source.audioProof.primaryLanguage)
              : null;
            if (detectedPrimary && detectedPrimary !== "en" && !allowsOwnLanguageAudio()) {
              failAudioVerification();
              return;
            }
            const englishTrack = tracks.find((track) => isEnglishAudioTrack(track.language, track.label));
            // WebKit often reports no audio tracks at all, or tracks without a
            // language label, for native HLS. Only reject when every reported
            // track is labelled with a known non-English language.
            const knownTracks = tracks.filter((track) => isKnownLanguageCode(track.language));
            if (tracks.length > 0 && knownTracks.length === tracks.length && !englishTrack && !allowsOwnLanguageAudio()) {
              failAudioVerification();
              return;
            }
            reportNativeAudioTracks(true);
          } finally {
            audioVerificationPending = false;
            // However the track inspection went, a source the user can hear
            // must not stay muted by the verification step.
            if (!audioVerificationFailed) vid.muted = lastVolume === 0;
          }
        };
        vid.addEventListener("loadedmetadata", nativeAudioVerificationListener, { once: true });
        vid.src = processCdnLink(src.url);
        if (startAt > 0) {
          // Seeking before metadata arrives is ignored by WebKit; wait for it.
          const seekToStart = () => {
            try {
              vid.currentTime = startAt;
            } catch {
              // Safari rejects seeks before the media is seekable
            }
          };
          if (vid.readyState >= 1) seekToStart();
          else vid.addEventListener("loadedmetadata", seekToStart, { once: true });
        }
        startCastKeepAlive(vid.src);
        // Some streams (segments served under non-video content types, unusual
        // playlists) do not load in the native player. Give it a few seconds,
        // then play the same source through hls.js if the WebView supports it.
        if (Hls.isSupported() && typeof MediaSource !== "undefined") {
          nativeFallbackPending = true;
          nativeFallbackVid = vid;
          nativeErrorListener = () => {
            if (!nativeReady) fallbackToHlsJs();
          };
          vid.addEventListener("error", nativeErrorListener, { once: true });
          nativeFallbackTimer = window.setTimeout(fallbackToHlsJs, 4500);
        }
        return;
      }

      startHlsJs(vid, src);
      return;
    }

    vid.src = processCdnLink(src.url);
    vid.currentTime = startAt;
  }

  function startHlsJs(vid: HTMLVideoElement, src: LoadableSource) {
    vid.muted = true;
    if (!Hls.isSupported()) throw new Error("HLS not supported");
    if (!hls) {
      hls = new Hls({
        maxBufferSize: 800 * 1000 * 1000, // 800 mb of buffering, should load more fragments at once
        maxBufferLength: 90, // stay up to 90 seconds ahead of the playhead
        maxMaxBufferLength: 180,
        backBufferLength: 90,
        startFragPrefetch: true, // fetch the first fragment before playback starts
        maxBufferHole: 0.5,
        nudgeOffset: 0.2,
        nudgeMaxRetry: 10,
        highBufferWatchdogPeriod: 2,
        fragLoadPolicy: {
          default: {
            maxLoadTimeMs: 45 * 1000, // allow it load extra long, fragments are slow if requested for the first time on an origin
            maxTimeToFirstByteMs: 20 * 1000,
            errorRetry: {
              maxNumRetry: 6,
              retryDelayMs: 500,
              maxRetryDelayMs: 6000,
            },
            timeoutRetry: {
              maxNumRetry: 6,
              maxRetryDelayMs: 4000,
              retryDelayMs: 500,
            },
          },
        },
        manifestLoadPolicy: {
          default: {
            maxLoadTimeMs: 30 * 1000,
            maxTimeToFirstByteMs: 20 * 1000,
            errorRetry: {
              maxNumRetry: 4,
              retryDelayMs: 500,
              maxRetryDelayMs: 8000,
            },
            timeoutRetry: {
              maxNumRetry: 4,
              maxRetryDelayMs: 4000,
              retryDelayMs: 500,
            },
          },
        },
        playlistLoadPolicy: {
          default: {
            maxLoadTimeMs: 30 * 1000,
            maxTimeToFirstByteMs: 20 * 1000,
            errorRetry: {
              maxNumRetry: 6,
              retryDelayMs: 500,
              maxRetryDelayMs: 8000,
            },
            timeoutRetry: {
              maxNumRetry: 6,
              maxRetryDelayMs: 4000,
              retryDelayMs: 500,
            },
          },
        },
        renderTextTracksNatively: false,
      });
      const currentHls = hls;
      currentHls.on(Hls.Events.ERROR, (event, data) => {
        console.error("HLS error", data);
        if (!data.fatal || hls !== currentHls) return;
        // A fatal missing manifest cannot be fixed by restarting the same
        // fragment loader. Let startup recovery try a different stream.
        const missing = data.response?.code === 404 || data.response?.code === 410;
        if (!missing && data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveries < 5) {
          networkRecoveries += 1;
          emit("loading", true);
          setTimeout(() => {
            if (hls === currentHls) currentHls.startLoad();
          }, 400 * networkRecoveries);
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 3) {
          mediaRecoveries += 1;
          currentHls.recoverMediaError();
          return;
        }
        clearStallWatchdog();
        clearStartupWatchdog();
        emit("loading", false);
        emit("error", {
          message: data.error?.message,
          stackTrace: data.error?.stack,
          errorName: data.error?.name ?? "HlsError",
          type: "hls",
        });
      });
      currentHls.on(Hls.Events.FRAG_BUFFERED, () => {
        networkRecoveries = 0;
        mediaRecoveries = 0;
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => reportAudioTracks(true));
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => {
        if (!hls) return;
        const track = hls.audioTracks[hls.audioTrack];
        if (!track) return;
        emit("changedaudiotrack", toDisplayAudioTrack(track.id.toString(), track.lang, track.name, fallbackAudioLanguage()));
      });
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => emit("captions", readHlsCaptionList()));
      hls.on(Hls.Events.SUBTITLE_TRACK_LOADED, (_event, data) => {
        const resolve = subtitleTrackPromises.get(String(data.id));
        if (resolve) resolve();
      });
      hls.on(Hls.Events.MANIFEST_LOADED, () => {
        if (!hls) return;
        emit("captions", readHlsCaptionList());
        reportLevels();
        setupQualityForHls();
        reportAudioTracks();
        if (src.audioProof.tracks.length > 0) {
          setTimeout(() => {
            if (hls === currentHls && !audioVerificationFailed && currentHls.audioTracks.length === 0) reportAudioTracks(true);
          }, 5000);
        }

        if (isExtensionActiveCached()) {
          hls.on(Hls.Events.LEVEL_LOADED, async (_, data) => {
            const chunkUrlsDomains = data.details.fragments.map((v) => new URL(v.url).hostname);
            const chunkUrls = [...new Set(chunkUrlsDomains)];

            await setDomainRule({
              ruleId: RULE_IDS.SET_DOMAINS_HLS,
              targetDomains: chunkUrls,
              requestHeaders: {
                ...src.preferredHeaders,
                ...src.headers,
              },
            });
          });
          hls.on(Hls.Events.AUDIO_TRACK_LOADED, async (_, data) => {
            const chunkUrlsDomains = data.details.fragments.map((v) => new URL(v.url).hostname);
            const chunkUrls = [...new Set(chunkUrlsDomains)];

            await setDomainRule({
              ruleId: RULE_IDS.SET_DOMAINS_HLS_AUDIO,
              targetDomains: chunkUrls,
              requestHeaders: {
                ...src.preferredHeaders,
                ...src.headers,
              },
            });
          });
        }
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, () => {
        if (!hls) return;
        const quality = hlsLevelToQuality(hls.levels[hls.currentLevel]);
        emit("changedquality", quality);
      });
    }

    hls.attachMedia(vid);
    hls.loadSource(processCdnLink(src.url));
    vid.currentTime = startAt;
    startCastKeepAlive(processCdnLink(src.url));
  }

  /**
   * Registers the element events once per video element. They used to be added
   * again on every source change, which stacked error handlers and turned
   * teardown noise into playback failures.
   */
  function attachVideoElementListeners(vid: HTMLVideoElement) {
    if (videoListenerController) return;
    const controller = new AbortController();
    videoListenerController = controller;
    const listenerOptions = { signal: controller.signal };

    // A play request may precede even the first HTTP response. Only the
    // playing event below confirms playback and locks in the chosen source.
    vid.addEventListener("play", () => emit("loading", vid.readyState < 3), listenerOptions);
    vid.addEventListener(
      "error",
      () => {
        // hls.js drives the element itself and reports fatal errors through its
        // own ERROR handler, so media-element errors while it is attached are
        // part of attaching/recovering, not playback failures.
        if (hls) return;
        // A native HLS attempt that hls.js can still take over is not a failure
        // yet: the error listener/timeout swaps in hls.js for the same stream.
        if (nativeFallbackPending) return;
        const err = vid.error;
        clearStartupWatchdog();
        clearLoadingGuard();
        // WebKit fires an error event with no MediaError when a source is torn
        // down (switching streams or clearing src). Reporting it used to show
        // "Unknown media error" and hide the stream that was about to play.
        if (!err) {
          if (source && vid.readyState === 0) emit("loading", false);
          return;
        }
        const errorDetails = getMediaErrorDetails(err);
        emit("error", {
          errorName: errorDetails.name,
          key: errorDetails.key,
          type: "htmlvideo",
        });
      },
      listenerOptions,
    );
    vid.addEventListener(
      "playing",
      () => {
        lastProgressAt = Date.now();
        clearStartupWatchdog();
        clearLoadingGuard();
        playRetryCount = 0;
        // Playback has begun: the audio check is over. A source the user can
        // hear must never stay muted by that check.
        audioVerificationPending = false;
        if (!audioVerificationFailed && vid.muted && lastVolume > 0) vid.muted = false;
        emit("loading", false);
        emit("play", undefined);
        startStallWatchdog();
        if (!hls && source?.type === "hls") reportNativeAudioTracks(false);
      },
      listenerOptions,
    );
    vid.addEventListener(
      "pause",
      () => {
        lastProgressAt = Date.now();
        emit("pause", undefined);
      },
      listenerOptions,
    );
    const playWhenReady = () => {
      if (wantsPlay) requestPlayback(vid);
    };
    vid.addEventListener(
      "canplay",
      () => {
        lastProgressAt = Date.now();
        clearLoadingGuard();
        emit("loading", false);
        playWhenReady();
      },
      listenerOptions,
    );
    vid.addEventListener("loadeddata", playWhenReady, listenerOptions);
    vid.addEventListener(
      "waiting",
      () => {
        armLoadingGuard();
        emit("loading", true);
      },
      listenerOptions,
    );
    vid.addEventListener("volumechange", () => emit("volumechange", vid.muted ? 0 : vid.volume), listenerOptions);
    vid.addEventListener(
      "timeupdate",
      () => {
        lastProgressAt = Date.now();
        emit("time", vid.currentTime);
      },
      listenerOptions,
    );
    vid.addEventListener(
      "loadedmetadata",
      () => {
        if (source?.type === "hls" && !hls && canPlayHlsNatively(vid)) {
          emit("qualities", ["unknown"]);
          emit("changedquality", "unknown");
          reportNativeAudioTracks(false);
        }
        emit("duration", vid.duration);
        // Browsers that block autoplay never fire canplay on a paused element, and
        // the spinner would hide the play button forever. Drop the spinner as soon
        // as the media is known so the play button can appear.
        clearLoadingGuard();
        emit("loading", false);
        playWhenReady();
      },
      listenerOptions,
    );
    vid.addEventListener(
      "progress",
      () => {
        emit("buffered", handleBuffered(vid.currentTime, vid.buffered));
      },
      listenerOptions,
    );
    vid.addEventListener(
      "webkitendfullscreen",
      () => {
        isFullscreen = false;
        emit("fullscreen", isFullscreen);
        if (!isFullscreen) emit("needstrack", false);
      },
      listenerOptions,
    );
    vid.addEventListener(
      "ratechange",
      () => {
        emit("playbackrate", vid.playbackRate);
      },
      listenerOptions,
    );
  }

  function detachVideoElementListeners() {
    videoListenerController?.abort();
    videoListenerController = null;
  }

  function setSource() {
    if (!videoElement || !source) return;
    if (!source.audioProof) {
      failAudioVerification();
      return;
    }
    setupSource(videoElement, source);
    attachVideoElementListeners(videoElement);

    // Play right away when the browser allows it. Mobile browsers reject
    // unmuted autoplay before a tap, and an unhandled rejection here is what
    // left the player spinning at 0:00:00, so fall back to the play button.
    armLoadingGuard();
    requestPlayback(videoElement);
  }

  function unloadSource() {
    audioVerificationPending = false;
    wantsPlay = false;
    clearStartupWatchdog();
    clearLoadingGuard();
    stopCastKeepAlive();
    clearStallWatchdog();
    clearNativeFallback();
    networkRecoveries = 0;
    mediaRecoveries = 0;
    subtitleTrackPromises.clear();
    if (nativeAudioVerificationListener && videoElement) {
      videoElement.removeEventListener("loadedmetadata", nativeAudioVerificationListener);
      nativeAudioVerificationListener = null;
    }
    if (videoElement) {
      videoElement.removeAttribute("src");
      videoElement.load();
    }
    if (hls) {
      const previousHls = hls;
      hls = null;
      previousHls.destroy();
    }
    emit("captions", []);
  }

  function destroyVideoElement() {
    detachVideoElementListeners();
    if (videoElement && airplayAvailabilityListener) {
      videoElement.removeEventListener("webkitplaybacktargetavailabilitychanged", airplayAvailabilityListener);
      airplayAvailabilityListener = null;
    }
    unloadSource();
    if (videoElement) {
      videoElement = null;
    }
  }

  function fullscreenChange() {
    if (fullscreenFallbackTimer !== null) {
      window.clearTimeout(fullscreenFallbackTimer);
      fullscreenFallbackTimer = null;
    }
    isFullscreen =
      !!document.fullscreenElement || // other browsers
      !!(document as any).webkitFullscreenElement; // safari
    emit("fullscreen", isFullscreen);
    if (!isFullscreen) emit("needstrack", false);
  }
  fscreen.addEventListener("fullscreenchange", fullscreenChange);

  return {
    on,
    off,
    getType() {
      return "web";
    },
    destroy: () => {
      destroyVideoElement();
      fscreen.removeEventListener("fullscreenchange", fullscreenChange);
    },
    load(ops) {
      if (!ops.source) unloadSource();
      automaticQuality = ops.automaticQuality;
      preferenceQuality = ops.preferredQuality;
      audioVerificationFailed = false;
      wantsPlay = false;
      clearStartupWatchdog();
      source = ops.source;
      // A freshly loaded source is not playing yet: keep the pause state in the
      // UI truthful so the play button is there when autoplay is not allowed.
      emit("pause", undefined);
      emit("loading", true);
      armLoadingGuard();
      startAt = ops.startAt;
      if (source && !source.audioProof) {
        failAudioVerification();
        return;
      }
      setSource();
    },
    changeQuality(newAutomaticQuality, newPreferredQuality) {
      if (source?.type !== "hls") return;
      automaticQuality = newAutomaticQuality;
      preferenceQuality = newPreferredQuality;
      setupQualityForHls();
    },

    processVideoElement(video) {
      destroyVideoElement();
      videoElement = video;

      const airplayVideo = video as HTMLVideoElement & { webkitShowPlaybackTargetPicker?: () => void };
      const supportsAirplayPicker = typeof airplayVideo.webkitShowPlaybackTargetPicker === "function";
      airplayAvailabilityListener = (event: Event) => {
        const availability = (event as Event & { availability?: string }).availability;
        emit("canairplay", supportsAirplayPicker || availability === "available");
      };
      video.addEventListener("webkitplaybacktargetavailabilitychanged", airplayAvailabilityListener);
      emit("canairplay", supportsAirplayPicker);

      setSource();
      this.setVolume(lastVolume);
    },
    processContainerElement(container) {
      containerElement = container;
    },
    setCaption() {},

    pause() {
      wantsPlay = false;
      clearStartupWatchdog();
      const vid = videoElement;
      if (!vid) return;
      // pause() on an already paused element fires no event, so tell the UI
      // directly or it would keep showing the pause control.
      const wasPaused = vid.paused;
      vid.pause();
      if (wasPaused) emit("pause", undefined);
    },
    play() {
      const vid = videoElement;
      if (!vid) return;
      wantsPlay = true;
      playRetryCount = 0;
      clearStartupWatchdog();
      armStartupWatchdog(TAP_START_WATCHDOG_MS);
      if (source) {
        const stalledNative =
          !hls && (vid.networkState === 3 || !!vid.error || vid.readyState === 0 || !vid.currentSrc);
        if (stalledNative) {
          // Nothing usable loaded yet (a blocked autoplay can leave the element
          // without any media): rebuild it inside this tap so the browser
          // treats play() as a fresh user gesture.
          const resumeAt = Number.isFinite(vid.currentTime) && vid.currentTime > 0 ? vid.currentTime : startAt;
          startAt = resumeAt;
          audioVerificationFailed = false;
          audioVerificationPending = false;
          setupSource(vid, source);
          attachVideoElementListeners(vid);
          armLoadingGuard();
        } else if (hls && vid.readyState === 0) {
          hls.startLoad();
        }
      }
      if (vid.readyState < 3) {
        armLoadingGuard();
        emit("loading", true);
      }
      requestPlayback(vid);
    },
    setSeeking(active) {
      if (active === isSeeking) return;
      isSeeking = active;

      // if it was playing when starting to seek, play again
      if (!active) {
        if (!isPausedBeforeSeeking) this.play();
        return;
      }

      isPausedBeforeSeeking = videoElement?.paused ?? true;
      this.pause();
    },
    setTime(t) {
      if (!videoElement) return;
      // clamp time between 0 and max duration
      let time = Math.min(t, videoElement.duration);
      time = Math.max(0, time);

      if (Number.isNaN(time)) return;
      emit("time", time);
      emit("seek", time);
      videoElement.currentTime = time;
    },
    async setVolume(v) {
      // clamp time between 0 and 1
      let volume = Math.min(v, 1);
      volume = Math.max(0, volume);

      // actually set
      lastVolume = volume;
      const vid = videoElement;
      if (!vid) return;
      vid.muted = volume === 0 || audioVerificationPending || audioVerificationFailed; // Muted attribute is always supported

      // update state
      const isChangeable = await canChangeVolume();
      // The player may have been torn down while the capability check was pending.
      if (!vid || videoElement !== vid) return;
      if (isChangeable) {
        vid.volume = volume;
      } else {
        // For browsers where it can't be changed
        emit("volumechange", volume === 0 ? 0 : 1);
      }
    },
    toggleFullscreen() {
      if (isFullscreen) {
        if (fullscreenFallbackTimer !== null) {
          window.clearTimeout(fullscreenFallbackTimer);
          fullscreenFallbackTimer = null;
        }
        isFullscreen = false;
        emit("fullscreen", isFullscreen);
        emit("needstrack", false);
        if (containerElement) containerElement.classList.remove("player-pseudo-fullscreen");
        document.documentElement.classList.remove("player-pseudo-fullscreen-active");
        if (fscreen.fullscreenElement) {
          fscreen.exitFullscreen();
          return;
        }
        const webkitExit = (document as any).webkitExitFullscreen;
        if ((document as any).webkitFullscreenElement && typeof webkitExit === "function") {
          webkitExit.call(document);
        }
        return;
      }

      // enter fullscreen
      if (fscreen.fullscreenElement || (document as any).webkitFullscreenElement) {
        isFullscreen = true;
        emit("fullscreen", true);
        return;
      }

      if (!containerElement) {
        if (videoElement && canWebkitFullscreen()) {
          isFullscreen = true;
          emit("fullscreen", true);
          emit("needstrack", true);
          const webkitVideo = videoElement as any;
          webkitVideo.webkitEnterFullscreen?.();
        }
        return;
      }

      if (canFullscreenAnyElement()) {
        let settled = false;
        const fallback = () => {
          if (settled) return;
          settled = true;
          if (!isFullscreen) return;
          if (fscreen.fullscreenElement || (document as any).webkitFullscreenElement) return;
          enterPseudoFullscreen();
        };
        isFullscreen = true;
        emit("fullscreen", true);
        try {
          const request = fscreen.requestFullscreen(containerElement as any) as unknown as Promise<void> | undefined;
          if (request && typeof request.catch === "function") {
            request.catch(() => fallback());
          }
          // Some iOS WebKit builds resolve the request without actually
          // entering fullscreen, or ignore it entirely. Fall back in-page.
          fullscreenFallbackTimer = window.setTimeout(fallback, 450);
        } catch {
          fallback();
        }
        return;
      }

      // In-page fullscreen keeps the app's own captions and controls in place
      // on WebKit/iPhone where element fullscreen is unavailable.
      enterPseudoFullscreen();
    },
    togglePictureInPicture() {
      if (!videoElement) return;
      if (canWebkitPictureInPicture()) {
        const webkitPlayer = videoElement as any;
        webkitPlayer.webkitSetPresentationMode(webkitPlayer.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture");
      }
      if (canPictureInPicture()) {
        if (videoElement !== document.pictureInPictureElement) {
          videoElement.requestPictureInPicture();
        } else {
          document.exitPictureInPicture();
        }
      }
    },
    startAirplay() {
      const videoPlayer = videoElement as any;
      if (videoPlayer && videoPlayer.webkitShowPlaybackTargetPicker) {
        videoPlayer.webkitShowPlaybackTargetPicker();
      }
    },
    setPlaybackRate(rate) {
      if (videoElement) videoElement.playbackRate = rate;
    },
    getCaptionList() {
      return readHlsCaptionList();
    },
    getSubtitleTracks() {
      return hls?.subtitleTracks ?? [];
    },
    async setSubtitlePreference(lang) {
      if (!isEnglishLanguage(lang)) throw new Error("Only English subtitles are available");
      const tracks = hls?.subtitleTracks ?? [];
      const track =
        tracks.find((t) => t.lang === lang && isEnglishLanguage(t.lang)) ??
        tracks.find((t) => isEnglishLanguage(t.lang) || isEnglishLanguage(t.name));
      if (!track) throw new Error("English subtitles are not available");
      hls?.setSubtitleOption(track);
      if (track.details !== undefined) return;

      // need to wait a moment before hls.js loads the subtitles
      const trackId = String(track.id);
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          subtitleTrackPromises.delete(trackId);
          reject(new Error("Subtitle track timed out"));
        }, 10000);
        subtitleTrackPromises.set(trackId, () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
    changeAudioTrack(track) {
      const english = isEnglishAudioTrack(track.language, track.label);
      audioPreference = english ? "en" : "original";
      if (hls) {
        const index = hls.audioTracks.findIndex((audioTrack) => audioTrack.id.toString() === track.id);
        if (index === -1) return false;
        hls.audioTrack = index;
        emit("changedaudiotrack", toDisplayAudioTrack(track.id, hls.audioTracks[index].lang, hls.audioTracks[index].name, fallbackAudioLanguage()));
        return true;
      }
      const nativeTracks = readNativeAudioTracks(videoElement);
      const nativeIndex = nativeTracks.findIndex((_, index) => String(index) === track.id);
      const nativeTrack = nativeIndex === -1 ? undefined : nativeTracks[nativeIndex];
      if (!nativeTrack) return false;
      nativeTracks.forEach((candidate) => {
        candidate.enabled = candidate === nativeTrack;
      });
      emit("changedaudiotrack", toDisplayAudioTrack(String(nativeIndex), nativeTrack.language, nativeTrack.label, fallbackAudioLanguage()));
      return true;
    },
    setMeta(newMeta) {
      meta = newMeta;
      if (hls) reportAudioTracks();
      else if (videoElement) reportNativeAudioTracks(false);
    },
    setAudioPreference(preference) {
      audioPreference = preference;
      if (hls) {
        reportAudioTracks();
        return;
      }
      reportNativeAudioTracks(true);
    },
  };
}
