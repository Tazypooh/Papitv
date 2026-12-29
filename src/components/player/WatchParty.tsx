import { FormEvent, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import {
  createWatchParty,
  getWatchPartyParticipantId,
  joinWatchParty,
  leaveWatchParty,
  setWatchPartyRemoteSubtitlesControlled,
  updateWatchParty,
  WatchPartyAudioState,
  WatchPartySnapshot,
  WatchPartyState,
  WatchPartySubtitleState,
  watchPartyEvents,
} from "@/backend/watchParty";
import { Icon, Icons } from "@/components/Icon";
import { Modal, ModalCard, useModal } from "@/components/overlays/Modal";
import { useCaptions } from "@/components/player/hooks/useCaptions";
import { useQueryParam } from "@/hooks/useQueryParams";
import { conf } from "@/setup/config";
import { CaptionListItem, playerStatus } from "@/stores/player/slices/source";
import { usePlayerStore } from "@/stores/player/store";
import { useSubtitleStore } from "@/stores/subtitles";
import { pickEnglishLanguageMatch } from "@/utils/language";

const MODAL_ID = "watch-party";
const PUBLISH_QUEUE_MS = 250;
const FOLLOWER_SYNC_INTERVAL_MS = 1000;
const FOLLOWER_DRIFT_TOLERANCE = 0.75;
const FOLLOWER_APPLY_GUARD_MS = 400;

type WatchPartyPresence = { participants: number; partyId: string | null };
let partyPresence: WatchPartyPresence = { partyId: null, participants: 1 };
const presenceListeners = new Set<() => void>();

function updatePartyPresence(partyId: string | null, participants: number) {
  if (partyPresence.partyId === partyId && partyPresence.participants === participants) return;
  partyPresence = { partyId, participants };
  presenceListeners.forEach((listener) => listener());
}

function subscribePresence(listener: () => void) {
  presenceListeners.add(listener);
  return () => {
    presenceListeners.delete(listener);
  };
}

function getPartyPresence() {
  return partyPresence;
}

export function WatchPartyButton() {
  const { t } = useTranslation();
  const modal = useModal(MODAL_ID);
  const presence = useSyncExternalStore(subscribePresence, getPartyPresence);
  return (
    <button
      type="button"
      aria-label={t("player.watchParty.title")}
      title={t("player.watchParty.title")}
      onClick={modal.show}
      className="tabbable flex items-center gap-2 rounded-full p-2 text-white transition-colors hover:bg-video-buttonBackground hover:bg-opacity-50">
      <Icon className="text-xl" icon={Icons.WATCH_PARTY} />
      {presence.partyId ? <span className="hidden text-xs sm:inline">{presence.participants}</span> : null}
    </button>
  );
}

function clampPlaybackRate(rate: unknown): number {
  const value = Number(rate);
  if (!Number.isFinite(value)) return 1;
  return Math.max(0.25, Math.min(4, value));
}

function findMatchingCaption(captions: CaptionListItem[], subtitles: WatchPartySubtitleState): CaptionListItem | undefined {
  if (subtitles.url) {
    const byUrl = captions.find((caption) => caption.url === subtitles.url);
    if (byUrl) return byUrl;
  }
  if (subtitles.label) {
    const byLabel = captions.find((caption) => caption.label === subtitles.label && caption.language === subtitles.language);
    if (byLabel) return byLabel;
  }
  if (subtitles.captionId) {
    const byId = captions.find((caption) => caption.id === subtitles.captionId);
    if (byId) return byId;
  }
  return undefined;
}

function buildSubtitleState(captions: CaptionListItem[]): WatchPartySubtitleState {
  const player = usePlayerStore.getState();
  const subtitleStore = useSubtitleStore.getState();
  const selected = player.caption.selected;
  const base: WatchPartySubtitleState = {
    enabled: subtitleStore.enabled,
    delay: subtitleStore.delay,
    overrideCasing: subtitleStore.overrideCasing,
  };
  if (!selected) return base;

  const listed =
    captions.find((caption) => caption.id === selected.id) ??
    player.captionList.find((caption) => caption.id === selected.id) ??
    (selected.url ? captions.find((caption) => caption.url === selected.url) : undefined);
  return {
    ...base,
    captionId: selected.id,
    language: selected.language,
    label: listed?.label,
    url: selected.url,
    ...(selected.language === "custom" && selected.srtData ? { srtData: selected.srtData.slice(0, 300_000) } : {}),
  };
}

function buildPartyState(mediaPath: string, captions: CaptionListItem[]): Omit<WatchPartyState, "updatedAt"> {
  const player = usePlayerStore.getState();
  const audioTrack = player.currentAudioTrack;
  const audioState: WatchPartyAudioState | null = audioTrack
    ? { id: audioTrack.id, language: audioTrack.language, label: audioTrack.label }
    : null;
  const video = typeof document !== "undefined" ? document.querySelector<HTMLVideoElement>("video") : null;
  const currentTime = video && Number.isFinite(video.currentTime) ? video.currentTime : player.progress.time;
  return {
    mediaPath,
    time: Math.max(0, currentTime),
    playing: player.mediaPlaying.isPlaying && !player.mediaPlaying.isPaused,
    playbackRate: clampPlaybackRate(player.mediaPlaying.playbackRate),
    subtitles: buildSubtitleState(captions),
    audioTrack: audioState,
  };
}

export function WatchPartySync() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const modal = useModal(MODAL_ID);
  const [partyParam, setPartyParam] = useQueryParam("party");
  const [code, setCode] = useState("");
  const [partyId, setPartyId] = useState<string | null>(null);
  const [isHost, setIsHost] = useState(false);
  const [participants, setParticipants] = useState(1);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const participantId = useMemo(getWatchPartyParticipantId, []);
  const { captions, selectCaptionById, disable } = useCaptions();
  const captionsRef = useRef(captions);
  const selectCaptionByIdRef = useRef(selectCaptionById);
  const disableRef = useRef(disable);
  captionsRef.current = captions;
  selectCaptionByIdRef.current = selectCaptionById;
  disableRef.current = disable;
  const locationRef = useRef(location);
  const navigateRef = useRef(navigate);
  locationRef.current = location;
  navigateRef.current = navigate;
  const eventSource = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | undefined>(undefined);
  const disconnectTimerRef = useRef<number | undefined>(undefined);
  const streamOpenedRef = useRef(false);
  const streamAttemptRef = useRef(0);
  const openStreamRef = useRef<(id: string) => void>(() => undefined);
  const hostNeedsReadyRef = useRef(false);
  const hostReadyTimerRef = useRef<number | undefined>(undefined);
  const partyIdRef = useRef<string | null>(null);
  const hostRef = useRef(false);
  const applyingRemoteState = useRef(false);
  const applyingSubtitlesRef = useRef(false);
  const pendingRemoteState = useRef<WatchPartyState | null>(null);
  const remoteStateRef = useRef<WatchPartyState | null>(null);
  const remoteSubtitlesRef = useRef<WatchPartySubtitleState | null>(null);
  const lastPathRef = useRef(location.pathname);
  const publishTimerRef = useRef<number | undefined>(undefined);
  const publishInFlightRef = useRef(false);
  const publishQueuedRef = useRef(false);
  const queuedStateRef = useRef<Omit<WatchPartyState, "updatedAt"> | null>(null);
  const display = usePlayerStore((state) => state.display);
  const status = usePlayerStore((state) => state.status);
  const hasMedia = usePlayerStore((state) => state.meta !== null);
  const currentPath = location.pathname;

  useEffect(() => {
    updatePartyPresence(partyId, participants);
  }, [participants, partyId]);

  // Followers get their subtitle timing from the host, so local subtitle
  // controls must not run and fight the host's delay.
  useEffect(() => {
    setWatchPartyRemoteSubtitlesControlled(!!partyId && !isHost);
  }, [isHost, partyId]);

  useEffect(() => {
    return () => {
      updatePartyPresence(null, 1);
      setWatchPartyRemoteSubtitlesControlled(false);
    };
  }, []);

  const closeEventSource = useCallback(() => {
    if (reconnectTimerRef.current !== undefined) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = undefined;
    }
    if (disconnectTimerRef.current !== undefined) {
      window.clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = undefined;
    }
    const source = eventSource.current;
    eventSource.current = null;
    source?.close();
  }, []);

  const endLocalParty = useCallback(
    (messageKey: string) => {
      closeEventSource();
      partyIdRef.current = null;
      hostRef.current = false;
      hostNeedsReadyRef.current = false;
      if (hostReadyTimerRef.current !== undefined) {
        window.clearTimeout(hostReadyTimerRef.current);
        hostReadyTimerRef.current = undefined;
      }
      pendingRemoteState.current = null;
      remoteStateRef.current = null;
      remoteSubtitlesRef.current = null;
      setPartyId(null);
      setIsHost(false);
      setConnected(false);
      setError(t(messageKey));
      setPartyParam(null);
    },
    [closeEventSource, setPartyParam, t],
  );

  const applyRemoteSubtitles = useCallback(async () => {
    if (hostRef.current || !partyIdRef.current) return;
    const subtitles = remoteSubtitlesRef.current;
    if (!subtitles) return;
    if (usePlayerStore.getState().status !== playerStatus.PLAYING) return;
    if (applyingSubtitlesRef.current) return;
    applyingSubtitlesRef.current = true;
    try {
      const delay = Math.max(-3600, Math.min(3600, Number.isFinite(subtitles.delay) ? subtitles.delay : 0));
      const applySettings = () => {
        const store = useSubtitleStore.getState();
        if (subtitles.overrideCasing !== undefined && store.overrideCasing !== subtitles.overrideCasing) {
          store.setOverrideCasing(subtitles.overrideCasing);
        }
        if (Math.abs(useSubtitleStore.getState().delay - delay) > 0.02) useSubtitleStore.getState().setDelay(delay);
      };

      if (!subtitles.enabled) {
        if (usePlayerStore.getState().caption.selected || useSubtitleStore.getState().enabled) disableRef.current();
      } else if (subtitles.language === "custom" && subtitles.srtData) {
        const selected = usePlayerStore.getState().caption.selected;
        if (!selected || selected.language !== "custom" || selected.srtData !== subtitles.srtData) {
          usePlayerStore.getState().setCaption({
            id: subtitles.captionId || "custom-caption",
            language: "custom",
            srtData: subtitles.srtData,
            url: subtitles.url,
          });
          useSubtitleStore.getState().setCustomSubs();
        }
      } else {
        const available = captionsRef.current;
        if (available.length > 0) {
          const selected = usePlayerStore.getState().caption.selected;
          const match = findMatchingCaption(available, subtitles) ?? pickEnglishLanguageMatch(available, subtitles.language || "en");
          if (match) {
            if (selected?.id !== match.id) {
              await selectCaptionByIdRef.current(match.id);
            } else if (!useSubtitleStore.getState().enabled) {
              useSubtitleStore.getState().setLanguage(match.language);
            }
          }
        }
      }
      applySettings();
    } catch {
      // The source or caption list changed while applying; the next sync retries.
    } finally {
      applyingSubtitlesRef.current = false;
    }
  }, []);

  const applyRemoteState = useCallback(
    (state: WatchPartyState) => {
      pendingRemoteState.current = state;
      const activePartyId = partyIdRef.current;
      if (!activePartyId || hostRef.current) return;
      remoteStateRef.current = state;
      if (state.subtitles) remoteSubtitlesRef.current = state.subtitles;
      const currentLocation = locationRef.current;
      if (state.mediaPath !== currentLocation.pathname) {
        const params = new URLSearchParams(currentLocation.search);
        params.set("party", activePartyId);
        params.delete("t");
        navigateRef.current({ pathname: state.mediaPath, search: params.toString() }, { replace: true });
        return;
      }

      const player = usePlayerStore.getState();
      if (player.status !== playerStatus.PLAYING || !player.display) return;

      const rate = clampPlaybackRate(state.playbackRate);
      const updatedAt = Number.isFinite(state.updatedAt) ? state.updatedAt : Date.now();
      const elapsed = state.playing ? Math.max(0, (Date.now() - updatedAt) / 1000) * rate : 0;
      const targetTime = Math.max(0, state.time + elapsed);
      const boundedTime = player.progress.duration > 0 ? Math.min(targetTime, player.progress.duration) : targetTime;
      applyingRemoteState.current = true;
      try {
        if (Math.abs((player.mediaPlaying.playbackRate || 1) - rate) > 0.01) player.display.setPlaybackRate(rate);
        const currentlyPlaying = player.mediaPlaying.isPlaying && !player.mediaPlaying.isPaused;
        if (state.playing && !currentlyPlaying) player.display.play();
        else if (!state.playing && currentlyPlaying) player.display.pause();
        const driftTolerance = state.playing ? FOLLOWER_DRIFT_TOLERANCE : 0.3;
        if (
          !player.mediaPlaying.isLoading &&
          Number.isFinite(boundedTime) &&
          Math.abs(player.progress.time - boundedTime) > driftTolerance
        ) {
          player.display.setTime(boundedTime);
        }
        const audioTrack = state.audioTrack;
        if (audioTrack) {
          const matchesTrack = (track: (typeof player.audioTracks)[number]) => {
            if (audioTrack.language) {
              if (track.language !== audioTrack.language) return false;
              return !audioTrack.label || track.label === audioTrack.label;
            }
            if (audioTrack.label) return track.label === audioTrack.label;
            return !!audioTrack.id && track.id === audioTrack.id;
          };
          const localTrack =
            player.audioTracks.find(matchesTrack) ??
            (audioTrack.language ? player.audioTracks.find((track) => track.language === audioTrack.language) : undefined) ??
            player.audioTracks.find((track) => !!audioTrack.id && track.id === audioTrack.id);
          if (localTrack && localTrack.id !== player.currentAudioTrack?.id) player.display.changeAudioTrack(localTrack);
        }
      } finally {
        window.setTimeout(() => {
          applyingRemoteState.current = false;
        }, FOLLOWER_APPLY_GUARD_MS);
      }
      if (state.subtitles) void applyRemoteSubtitles();
    },
    [applyRemoteSubtitles],
  );

  const publishState = useCallback(
    async (state?: Omit<WatchPartyState, "updatedAt">) => {
      const id = partyIdRef.current;
      if (!id || !hostRef.current || applyingRemoteState.current) return;
      if (!state) {
        if (hostNeedsReadyRef.current) return;
        // After a refresh (or while the next episode loads) the host's player
        // has no stream, or has not read its metadata yet; don't overwrite the
        // room with an empty 0:00 state in the meantime.
        const player = usePlayerStore.getState();
        const video = typeof document !== "undefined" ? document.querySelector<HTMLVideoElement>("video") : null;
        const duration = video && Number.isFinite(video.duration) ? video.duration : player.progress.duration;
        if (!player.source || player.status !== playerStatus.PLAYING || !(duration > 0)) return;
      }
      const nextState = state ?? buildPartyState(locationRef.current.pathname, captionsRef.current);
      if (publishInFlightRef.current) {
        queuedStateRef.current = nextState;
        publishQueuedRef.current = true;
        return;
      }
      publishInFlightRef.current = true;
      const connectionError = t("player.watchParty.connectionError");
      try {
        await updateWatchParty(id, participantId, nextState);
        setError((current) => (current === connectionError ? null : current));
      } catch {
        setError(connectionError);
      } finally {
        publishInFlightRef.current = false;
        if (publishQueuedRef.current) {
          publishQueuedRef.current = false;
          const queued = queuedStateRef.current;
          queuedStateRef.current = null;
          if (queued) void publishState(queued);
        }
      }
    },
    [participantId, t],
  );

  const markHostReady = useCallback((): boolean => {
    if (!hostNeedsReadyRef.current) return false;
    hostNeedsReadyRef.current = false;
    if (hostReadyTimerRef.current !== undefined) {
      window.clearTimeout(hostReadyTimerRef.current);
      hostReadyTimerRef.current = undefined;
    }
    return true;
  }, []);

  const queuePublish = useCallback(() => {
    if (publishTimerRef.current !== undefined) return;
    publishTimerRef.current = window.setTimeout(() => {
      publishTimerRef.current = undefined;
      void publishState();
    }, PUBLISH_QUEUE_MS);
  }, [publishState]);

  const openStream = useCallback(
    (id: string) => {
      closeEventSource();
      const source = watchPartyEvents(id, participantId);
      eventSource.current = source;
      streamOpenedRef.current = false;

      const reopen = (delay: number, verifyRoom: boolean) => {
        if (reconnectTimerRef.current !== undefined) return;
        // Drop this EventSource ourselves: a closed stream window (the Netlify
        // function answers in short windows) is bridged in a moment instead of
        // waiting for the browser's multi-second retry.
        if (eventSource.current === source) {
          eventSource.current = null;
          source.close();
        }
        if (disconnectTimerRef.current === undefined) {
          disconnectTimerRef.current = window.setTimeout(() => {
            disconnectTimerRef.current = undefined;
            if (partyIdRef.current === id) setConnected(false);
          }, 3500);
        }
        reconnectTimerRef.current = window.setTimeout(() => {
          reconnectTimerRef.current = undefined;
          if (partyIdRef.current !== id) return;
          if (!verifyRoom) {
            openStreamRef.current(id);
            return;
          }
          void joinWatchParty(id, participantId)
            .then((room) => {
              if (partyIdRef.current !== id) return;
              setParticipants(room.participants);
              openStreamRef.current(id);
            })
            .catch((error: unknown) => {
              if (partyIdRef.current !== id) return;
              const status = (error as { status?: number } | null)?.status;
              if (status === 404) {
                endLocalParty("player.watchParty.ended");
                return;
              }
              // The request itself failed (a background hiccup or a busy
              // server), not the room: keep the party and check again shortly.
              reopen(Math.min(4000, 500 * Math.max(1, streamAttemptRef.current)), true);
            });
        }, delay);
      };

      source.onopen = () => {
        if (eventSource.current !== source) return;
        streamOpenedRef.current = true;
        streamAttemptRef.current = 0;
        if (disconnectTimerRef.current !== undefined) {
          window.clearTimeout(disconnectTimerRef.current);
          disconnectTimerRef.current = undefined;
        }
        setConnected(true);
      };
      source.onerror = () => {
        if (eventSource.current !== source) return;
        streamAttemptRef.current += 1;
        const attempt = streamAttemptRef.current;
        if (source.readyState === EventSource.CLOSED) {
          // The browser stopped retrying this stream; only keep the party if
          // the room is still there, otherwise the host has ended it.
          reopen(Math.min(4000, 400 * attempt), true);
          return;
        }
        reopen(streamOpenedRef.current ? 150 : Math.min(4000, 600 * attempt), false);
      };
      const readSnapshot = (event: Event) => {
        if (eventSource.current !== source) return;
        const data = JSON.parse((event as MessageEvent<string>).data) as WatchPartySnapshot;
        setParticipants(data.participants);
        if (!hostRef.current) applyRemoteState(data.state);
      };
      source.addEventListener("snapshot", readSnapshot);
      source.addEventListener("sync", readSnapshot);
      source.addEventListener("participants", (event) => {
        if (eventSource.current !== source) return;
        const data = JSON.parse((event as MessageEvent<string>).data) as { participants: number };
        setParticipants(data.participants);
      });
      source.addEventListener("ended", () => {
        if (eventSource.current !== source) return;
        endLocalParty("player.watchParty.ended");
      });
    },
    [applyRemoteState, closeEventSource, endLocalParty, participantId],
  );
  openStreamRef.current = openStream;

  const connectToParty = useCallback(
    async (id: string, updateUrl: boolean) => {
      setBusy(true);
      setError(null);
      try {
        const room = await joinWatchParty(id.trim().toLowerCase(), participantId);
        const joinedAsHost = !!room.hostId && room.hostId === participantId;
        partyIdRef.current = room.id;
        hostRef.current = joinedAsHost;
        hostNeedsReadyRef.current = joinedAsHost;
        if (hostReadyTimerRef.current !== undefined) {
          window.clearTimeout(hostReadyTimerRef.current);
          hostReadyTimerRef.current = undefined;
        }
        if (joinedAsHost) {
          // A host coming back to the room (refresh, invite link) waits until
          // its own player has reported a real position before publishing.
          hostReadyTimerRef.current = window.setTimeout(() => {
            hostReadyTimerRef.current = undefined;
            if (markHostReady()) void publishState();
          }, 8000);
        }
        setPartyId(room.id);
        setIsHost(joinedAsHost);
        setParticipants(room.participants);
        applyRemoteState(room.state);
        openStream(room.id);
        if (updateUrl || partyParam !== room.id) {
          const params = new URLSearchParams(location.search);
          params.set("party", room.id);
          params.delete("t");
          navigate({ pathname: room.state.mediaPath, search: params.toString() }, { replace: true });
          setPartyParam(room.id);
        } else if (room.state.mediaPath !== location.pathname) {
          const params = new URLSearchParams(location.search);
          params.set("party", room.id);
          params.delete("t");
          navigate({ pathname: room.state.mediaPath, search: params.toString() }, { replace: true });
        }
      } catch {
        setError(t("player.watchParty.joinFailed"));
        setPartyParam(null);
      } finally {
        setBusy(false);
      }
    },
    [applyRemoteState, location.pathname, location.search, markHostReady, navigate, openStream, participantId, partyParam, publishState, setPartyParam, t],
  );

  useEffect(() => {
    if (!partyParam || partyParam === partyIdRef.current) return;
    void connectToParty(partyParam, false);
  }, [connectToParty, partyParam]);

  useEffect(() => {
    if (!partyId || !isHost || !display) return;
    const onPlaybackChange = () => {
      void publishState();
    };
    const onSeek = (time: number) => {
      markHostReady();
      // The display sets the element's time right after emitting this event,
      // so publish the seek target itself instead of the old element time.
      const next = buildPartyState(locationRef.current.pathname, captionsRef.current);
      if (typeof time === "number" && Number.isFinite(time)) next.time = Math.max(0, time);
      void publishState(next);
    };
    const onTime = () => {
      if (markHostReady()) void publishState();
    };
    display.on("play", onPlaybackChange);
    display.on("pause", onPlaybackChange);
    display.on("seek", onSeek);
    display.on("playbackrate", onPlaybackChange);
    display.on("time", onTime);
    const interval = window.setInterval(() => void publishState(), 5000);

    return () => {
      display.off("play", onPlaybackChange);
      display.off("pause", onPlaybackChange);
      display.off("seek", onSeek);
      display.off("playbackrate", onPlaybackChange);
      display.off("time", onTime);
      window.clearInterval(interval);
    };
  }, [display, isHost, partyId, markHostReady, publishState]);

  useEffect(() => {
    if (!partyId || !isHost) return;
    const initialPlayer = usePlayerStore.getState();
    let lastCaption = initialPlayer.caption.selected;
    let lastCaptionList = initialPlayer.captionList;
    let lastRate = initialPlayer.mediaPlaying.playbackRate;
    let lastAudio = initialPlayer.currentAudioTrack;
    let lastPlaying = initialPlayer.mediaPlaying.isPlaying;
    let lastPaused = initialPlayer.mediaPlaying.isPaused;
    let lastLoading = initialPlayer.mediaPlaying.isLoading;
    let lastStatus = initialPlayer.status;
    const unsubscribePlayer = usePlayerStore.subscribe((state) => {
      const changed =
        state.caption.selected !== lastCaption ||
        state.captionList !== lastCaptionList ||
        state.mediaPlaying.playbackRate !== lastRate ||
        state.currentAudioTrack !== lastAudio;
      const playbackChanged =
        state.mediaPlaying.isPlaying !== lastPlaying ||
        state.mediaPlaying.isPaused !== lastPaused ||
        state.mediaPlaying.isLoading !== lastLoading ||
        state.status !== lastStatus;
      if (!changed && !playbackChanged) return;
      lastCaption = state.caption.selected;
      lastCaptionList = state.captionList;
      lastRate = state.mediaPlaying.playbackRate;
      lastAudio = state.currentAudioTrack;
      lastPlaying = state.mediaPlaying.isPlaying;
      lastPaused = state.mediaPlaying.isPaused;
      lastLoading = state.mediaPlaying.isLoading;
      lastStatus = state.status;
      queuePublish();
    });

    const initialSubtitles = useSubtitleStore.getState();
    let lastEnabled = initialSubtitles.enabled;
    let lastOverrideCasing = initialSubtitles.overrideCasing;
    let lastDelay = initialSubtitles.delay;
    const unsubscribeSubtitles = useSubtitleStore.subscribe((state) => {
      if (
        state.enabled === lastEnabled &&
        state.overrideCasing === lastOverrideCasing &&
        Math.abs(state.delay - lastDelay) <= 0.02
      ) {
        return;
      }
      lastEnabled = state.enabled;
      lastOverrideCasing = state.overrideCasing;
      lastDelay = state.delay;
      queuePublish();
    });

    return () => {
      unsubscribePlayer();
      unsubscribeSubtitles();
      if (publishTimerRef.current !== undefined) {
        window.clearTimeout(publishTimerRef.current);
        publishTimerRef.current = undefined;
      }
    };
  }, [isHost, partyId, queuePublish]);

  useEffect(() => {
    if (!partyId || isHost || status !== playerStatus.PLAYING || !display) return;
    const state = remoteStateRef.current ?? pendingRemoteState.current;
    if (state) applyRemoteState(state);
  }, [applyRemoteState, display, isHost, location.pathname, partyId, status]);

  useEffect(() => {
    if (!partyId || isHost || !display) return;
    const resync = () => {
      if (applyingRemoteState.current) return;
      const state = remoteStateRef.current;
      if (state) applyRemoteState(state);
    };
    const onLocalChange = () => {
      if (applyingRemoteState.current) return;
      window.setTimeout(resync, 80);
    };
    display.on("play", onLocalChange);
    display.on("pause", onLocalChange);
    display.on("seek", onLocalChange);
    display.on("playbackrate", onLocalChange);
    const interval = window.setInterval(resync, FOLLOWER_SYNC_INTERVAL_MS);

    return () => {
      display.off("play", onLocalChange);
      display.off("pause", onLocalChange);
      display.off("seek", onLocalChange);
      display.off("playbackrate", onLocalChange);
      window.clearInterval(interval);
    };
  }, [applyRemoteState, display, isHost, partyId]);

  useEffect(() => {
    if (!partyId || isHost) return;
    const apply = () => {
      if (!applyingSubtitlesRef.current) void applyRemoteSubtitles();
    };
    let lastSelected = usePlayerStore.getState().caption.selected;
    let lastList = usePlayerStore.getState().captionList;
    const unsubscribePlayer = usePlayerStore.subscribe((state) => {
      if (state.caption.selected === lastSelected && state.captionList === lastList) return;
      lastSelected = state.caption.selected;
      lastList = state.captionList;
      apply();
    });

    const initialSubtitles = useSubtitleStore.getState();
    let lastEnabled = initialSubtitles.enabled;
    let lastCasing = initialSubtitles.overrideCasing;
    let lastDelay = initialSubtitles.delay;
    const unsubscribeSubtitles = useSubtitleStore.subscribe((state) => {
      if (
        state.enabled === lastEnabled &&
        state.overrideCasing === lastCasing &&
        Math.abs(state.delay - lastDelay) <= 0.02
      ) {
        return;
      }
      lastEnabled = state.enabled;
      lastCasing = state.overrideCasing;
      lastDelay = state.delay;
      apply();
    });

    return () => {
      unsubscribePlayer();
      unsubscribeSubtitles();
    };
  }, [applyRemoteSubtitles, isHost, partyId]);

  useEffect(() => {
    if (!partyId || isHost) return;
    if (remoteSubtitlesRef.current) void applyRemoteSubtitles();
  }, [applyRemoteSubtitles, captions, isHost, partyId]);

  useEffect(() => {
    if (!partyId || !isHost || lastPathRef.current === currentPath) return;
    lastPathRef.current = currentPath;
    const next = buildPartyState(currentPath, captionsRef.current);
    // Tell followers which title/episode to open, but let the host's real playback
    // state announce when it actually starts instead of claiming it is playing.
    void publishState({ ...next, time: 0, playing: false });
  }, [currentPath, isHost, partyId, publishState]);

  useEffect(() => {
    return () => {
      closeEventSource();
      if (publishTimerRef.current !== undefined) {
        window.clearTimeout(publishTimerRef.current);
        publishTimerRef.current = undefined;
      }
      publishQueuedRef.current = false;
      queuedStateRef.current = null;
      const id = partyIdRef.current;
      if (!id) return;
      hostRef.current = false;
      hostNeedsReadyRef.current = false;
      if (hostReadyTimerRef.current !== undefined) {
        window.clearTimeout(hostReadyTimerRef.current);
        hostReadyTimerRef.current = undefined;
      }
      const body = JSON.stringify({ participantId });
      if (navigator.sendBeacon) {
        navigator.sendBeacon(`/api/watch-party/${encodeURIComponent(id)}/leave`, new Blob([body], { type: "application/json" }));
      } else {
        void leaveWatchParty(id, participantId);
      }
      partyIdRef.current = null;
    };
  }, [closeEventSource, participantId]);

  const startParty = useCallback(async () => {
    const player = usePlayerStore.getState();
    if (!player.meta) return;
    setBusy(true);
    setError(null);
    try {
      const room = await createWatchParty(participantId, buildPartyState(location.pathname, captionsRef.current));
      partyIdRef.current = room.id;
      hostRef.current = true;
      hostNeedsReadyRef.current = false;
      if (hostReadyTimerRef.current !== undefined) {
        window.clearTimeout(hostReadyTimerRef.current);
        hostReadyTimerRef.current = undefined;
      }
      lastPathRef.current = location.pathname;
      setPartyId(room.id);
      setIsHost(true);
      setParticipants(room.participants);
      openStream(room.id);
      const params = new URLSearchParams(location.search);
      params.set("party", room.id);
      setPartyParam(room.id);
      navigate({ pathname: location.pathname, search: params.toString() }, { replace: true });
    } catch {
      setError(t("player.watchParty.createFailed"));
    } finally {
      setBusy(false);
    }
  }, [location.pathname, location.search, navigate, openStream, participantId, setPartyParam, t]);

  const joinByCode = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      if (code.trim()) void connectToParty(code.trim(), true);
    },
    [code, connectToParty],
  );

  const leave = useCallback(async () => {
    const id = partyIdRef.current;
    closeEventSource();
    if (publishTimerRef.current !== undefined) {
      window.clearTimeout(publishTimerRef.current);
      publishTimerRef.current = undefined;
    }
    publishQueuedRef.current = false;
    queuedStateRef.current = null;
    partyIdRef.current = null;
    hostRef.current = false;
    hostNeedsReadyRef.current = false;
    if (hostReadyTimerRef.current !== undefined) {
      window.clearTimeout(hostReadyTimerRef.current);
      hostReadyTimerRef.current = undefined;
    }
    pendingRemoteState.current = null;
    remoteStateRef.current = null;
    remoteSubtitlesRef.current = null;
    setPartyId(null);
    setIsHost(false);
    setConnected(false);
    setParticipants(1);
    setError(null);
    if (id) {
      try {
        await leaveWatchParty(id, participantId);
      } catch {
        // The local party is closed even if the server has already expired it.
      }
    }
    const params = new URLSearchParams(location.search);
    params.delete("party");
    navigate({ pathname: location.pathname, search: params.toString() }, { replace: true });
    setPartyParam(null);
  }, [closeEventSource, location.pathname, location.search, navigate, participantId, setPartyParam]);

  const inviteUrl = useMemo(() => {
    if (!partyId || typeof window === "undefined") return "";
    const url = new URL(window.location.href);
    const params = new URLSearchParams(location.search);
    params.set("party", partyId);
    const routeSearch = params.toString();

    if (conf().NORMAL_ROUTER) {
      url.pathname = location.pathname;
      url.search = routeSearch;
      url.hash = location.hash;
    } else {
      url.hash = `${location.pathname}?${routeSearch}`;
    }

    return url.toString();
  }, [location.hash, location.pathname, location.search, partyId]);

  const copyInvite = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setError(t("player.watchParty.copied"));
    } catch {
      setError(t("player.watchParty.copyUnavailable"));
    }
  }, [inviteUrl, t]);

  return (
    <Modal id={MODAL_ID}>
      <ModalCard>
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-type-emphasis">{t("player.watchParty.title")}</h2>
              <p className="mt-1 text-sm text-type-secondary">
                {partyId
                  ? t("player.watchParty.participants", { count: participants })
                  : t("player.watchParty.description")}
              </p>
            </div>
            <button type="button" aria-label={t("overlays.close")} className="rounded p-2 text-white hover:bg-white/10" onClick={modal.hide}>
              <Icon icon={Icons.X} />
            </button>
          </div>

          {partyId ? (
            <div className="mt-6 space-y-4">
              <div className="rounded-lg bg-background-secondary p-4">
                <p className="text-sm text-type-secondary">{t("player.watchParty.roomCode")}</p>
                <p className="mt-1 font-mono text-2xl font-semibold tracking-[0.2em] text-type-emphasis">{partyId.toUpperCase()}</p>
                <p className="mt-2 text-sm text-type-secondary">
                  {connected ? t("player.watchParty.connected") : t("player.watchParty.reconnecting")}
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <button type="button" className="rounded-lg bg-buttons-purple px-4 py-3 font-medium text-white hover:bg-buttons-purpleHover" onClick={() => void copyInvite()}>
                  {t("player.watchParty.copyInvite")}
                </button>
                <button type="button" className="rounded-lg bg-buttons-cancel px-4 py-3 font-medium text-white" onClick={() => void leave()}>
                  {t("player.watchParty.leave")}
                </button>
              </div>
              {!isHost ? <p className="text-sm text-type-secondary">{t("player.watchParty.hostControls")}</p> : null}
            </div>
          ) : (
            <div className="mt-6 space-y-5">
              {hasMedia && status === playerStatus.PLAYING ? (
                <button
                  type="button"
                  disabled={busy}
                  className="w-full rounded-lg bg-buttons-purple px-4 py-3 font-semibold text-white hover:bg-buttons-purpleHover disabled:opacity-60"
                  onClick={() => void startParty()}>
                  {t("player.watchParty.create")}
                </button>
              ) : null}
              <form className="space-y-3" onSubmit={joinByCode}>
                <label className="block text-sm text-type-secondary" htmlFor="watch-party-code">
                  {t("player.watchParty.joinLabel")}
                </label>
                <div className="flex gap-3">
                  <input
                    id="watch-party-code"
                    autoComplete="off"
                    maxLength={8}
                    value={code}
                    onChange={(event) => setCode(event.target.value.replace(/[^a-f0-9]/gi, "").slice(0, 8))}
                    placeholder={t("player.watchParty.codePlaceholder")}
                    className="min-w-0 flex-1 rounded-lg border border-utils-divider bg-authentication-inputBg px-4 py-3 font-mono uppercase text-white placeholder:text-type-secondary"
                  />
                  <button type="submit" disabled={busy || code.trim().length < 8} className="rounded-lg bg-buttons-purple px-4 py-3 font-medium text-white disabled:opacity-50">
                    {busy ? t("player.watchParty.joining") : t("player.watchParty.join")}
                  </button>
                </div>
              </form>
            </div>
          )}

          {error ? <p role="status" className="mt-4 text-sm text-type-secondary">{error}</p> : null}
        </ModalCard>
      </Modal>
  );
}
