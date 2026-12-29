import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  hlsInstances: [] as Array<Record<string, unknown>>,
  nativeHls: { value: true },
}));

vi.mock("hls.js", () => {
  class FakeHls {
    static isSupported() {
      return true;
    }

    static Events = {
      ERROR: "hlsError",
      FRAG_BUFFERED: "hlsFragBuffered",
      AUDIO_TRACKS_UPDATED: "hlsAudioTracksUpdated",
      AUDIO_TRACK_SWITCHED: "hlsAudioTrackSwitched",
      SUBTITLE_TRACKS_UPDATED: "hlsSubtitleTracksUpdated",
      SUBTITLE_TRACK_LOADED: "hlsSubtitleTrackLoaded",
      MANIFEST_LOADED: "hlsManifestLoaded",
      LEVEL_SWITCHED: "hlsLevelSwitched",
      LEVEL_LOADED: "hlsLevelLoaded",
      AUDIO_TRACK_LOADED: "hlsAudioTrackLoaded",
    };

    static ErrorTypes = {
      NETWORK_ERROR: "networkError",
      MEDIA_ERROR: "mediaError",
    };

    audioTracks: unknown[] = [];
    subtitleTracks: unknown[] = [];
    levels: unknown[] = [];
    currentLevel = -1;
    loadLevel = -1;
    audioTrack = 0;
    handlers = new Map<string, Array<(event: string, data?: unknown) => void>>();

    constructor() {
      hoisted.hlsInstances.push(this as unknown as Record<string, unknown>);
    }

    on(event: string, handler: (event: string, data?: unknown) => void) {
      const list = this.handlers.get(event) ?? [];
      list.push(handler);
      this.handlers.set(event, list);
      return this;
    }

    emit(event: string, data?: unknown) {
      for (const handler of this.handlers.get(event) ?? []) handler(event, data);
    }

    attachMedia() {}

    loadSource() {}

    destroy() {}

    startLoad() {}

    stopLoad() {}

    recoverMediaError() {}
  }

  return { default: FakeHls };
});

vi.mock("@/utils/detectFeatures", () => ({
  canPlayHlsNatively: () => hoisted.nativeHls.value,
  canChangeVolume: async () => true,
  canFullscreen: () => false,
  canFullscreenAnyElement: () => false,
  canWebkitFullscreen: () => false,
  canPictureInPicture: () => false,
  canWebkitPictureInPicture: () => false,
}));

vi.mock("@/backend/extension/messaging", () => ({
  RULE_IDS: { PREPARE_STREAM: 1, SET_DOMAINS_HLS: 2, SET_DOMAINS_HLS_AUDIO: 3 },
  isExtensionActiveCached: () => false,
  setDomainRule: async () => undefined,
}));

vi.mock("fscreen", () => ({
  default: {
    fullscreenEnabled: false,
    fullscreenElement: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  },
}));

import type { DisplayError } from "@/components/player/display/displayInterface";
import { MWMediaType } from "@/backend/metadata/types/mw";
import type { AudioTrack } from "@/stores/player/slices/source";

import { makeVideoElementDisplayInterface } from "./base";

function makeHlsSource() {
  return {
    type: "hls" as const,
    url: "https://media.example/master.m3u8",
    audioProof: { language: "en" as const, tracks: [] },
  };
}

function makeVideo() {
  const video = document.createElement("video");
  Object.defineProperty(video, "play", { configurable: true, value: vi.fn(() => Promise.resolve()) });
  Object.defineProperty(video, "load", { configurable: true, value: vi.fn() });
  return video;
}

function setMediaError(video: HTMLVideoElement, code: number | null) {
  Object.defineProperty(video, "error", {
    configurable: true,
    value: code === null ? null : { code, message: "" },
  });
}

function loadHls(display: ReturnType<typeof makeVideoElementDisplayInterface>, video: HTMLVideoElement) {
  display.load({
    source: makeHlsSource(),
    startAt: 0,
    automaticQuality: false,
    preferredQuality: null,
  });
  display.processVideoElement(video);
}

describe("video element display error handling", () => {
  beforeEach(() => {
    hoisted.hlsInstances.length = 0;
    hoisted.nativeHls.value = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("hands a failing native HLS stream to hls.js when a standard MediaSource exists", () => {
    vi.stubGlobal("MediaSource", {});
    const display = makeVideoElementDisplayInterface();
    const errors: DisplayError[] = [];
    display.on("error", (error) => errors.push(error));
    const video = makeVideo();

    loadHls(display, video);
    // WebKit fires an error event without a MediaError when the native player
    // gives up; hls.js takes the stream over on the same event.
    setMediaError(video, null);
    video.dispatchEvent(new Event("error"));

    expect(hoisted.hlsInstances).toHaveLength(1);
    expect(errors).toHaveLength(0);
    display.destroy();
  });

  it("keeps native HLS when only ManagedMediaSource is available", () => {
    vi.stubGlobal("ManagedMediaSource", function ManagedMediaSource() {});
    const display = makeVideoElementDisplayInterface();
    const errors: DisplayError[] = [];
    display.on("error", (error) => errors.push(error));
    const video = makeVideo();

    loadHls(display, video);
    setMediaError(video, null);
    video.dispatchEvent(new Event("error"));

    expect(video.getAttribute("src")).toBe("https://media.example/master.m3u8");
    expect(hoisted.hlsInstances).toHaveLength(0);
    expect(errors).toHaveLength(0);
    display.destroy();
  });

  it("starts when media becomes ready after Play was tapped", () => {
    const display = makeVideoElementDisplayInterface();
    const video = makeVideo();
    loadHls(display, video);
    const playMock = video.play as ReturnType<typeof vi.fn>;
    playMock.mockClear();

    display.play();
    expect(playMock).toHaveBeenCalledOnce();
    playMock.mockClear();

    // The first play request ran before data was ready; the stream arriving
    // should start playback without needing another tap.
    Object.defineProperty(video, "paused", { configurable: true, value: true });
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(playMock).toHaveBeenCalledOnce();
    display.destroy();
  });

  it("retries play when the browser rejects it and stops retrying after pause", async () => {
    vi.useFakeTimers();
    try {
      const display = makeVideoElementDisplayInterface();
      const video = makeVideo();
      loadHls(display, video);
      const playMock = video.play as ReturnType<typeof vi.fn>;
      playMock.mockClear();
      Object.defineProperty(video, "paused", { configurable: true, value: true });
      const blocked = () => Promise.reject(Object.assign(new Error("blocked"), { name: "NotAllowedError" }));

      // A tap that lands before the browser lets media play is retried.
      playMock.mockImplementationOnce(blocked);
      display.play();
      expect(playMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(300);
      expect(playMock).toHaveBeenCalledTimes(2);

      // Pausing cancels the pending retry.
      playMock.mockImplementationOnce(blocked);
      display.play();
      expect(playMock).toHaveBeenCalledTimes(3);
      display.pause();
      await vi.advanceTimersByTimeAsync(2000);
      expect(playMock).toHaveBeenCalledTimes(3);
      display.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a stream that never starts so the next source can play", async () => {
    vi.useFakeTimers();
    try {
      const display = makeVideoElementDisplayInterface();
      const errors: DisplayError[] = [];
      display.on("error", (error) => errors.push(error));
      const loading: boolean[] = [];
      display.on("loading", (isLoading) => loading.push(isLoading));
      const video = makeVideo();
      loadHls(display, video);
      Object.defineProperty(video, "paused", { configurable: true, value: true });

      display.play();
      await vi.advanceTimersByTimeAsync(7000);
      expect(errors).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(2000);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ errorName: "PlaybackStalled", key: "playback-stalled" });
      expect(loading[loading.length - 1]).toBe(false);
      display.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits while the page is hidden instead of blaming the stream", async () => {
    vi.useFakeTimers();
    try {
      const display = makeVideoElementDisplayInterface();
      const errors: DisplayError[] = [];
      display.on("error", (error) => errors.push(error));
      const video = makeVideo();
      loadHls(display, video);
      Object.defineProperty(video, "paused", { configurable: true, value: true });
      let visibility: DocumentVisibilityState = "hidden";
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
      try {
        display.play();
        await vi.advanceTimersByTimeAsync(20000);
        expect(errors).toHaveLength(0);

        visibility = "visible";
        await vi.advanceTimersByTimeAsync(5000);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatchObject({ errorName: "PlaybackStalled", key: "playback-stalled" });
      } finally {
        delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
      }
      display.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not blame a stream that loaded and is waiting for a tap", async () => {
    vi.useFakeTimers();
    try {
      const display = makeVideoElementDisplayInterface();
      const errors: DisplayError[] = [];
      display.on("error", (error) => errors.push(error));
      const video = makeVideo();
      loadHls(display, video);
      Object.defineProperty(video, "paused", { configurable: true, value: true });
      Object.defineProperty(video, "readyState", { configurable: true, value: 3 });

      display.play();
      await vi.advanceTimersByTimeAsync(20000);
      expect(errors).toHaveLength(0);
      display.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the paused state when a source loads or pause is tapped again", () => {
    const display = makeVideoElementDisplayInterface();
    const pausedEvents: boolean[] = [];
    display.on("pause", () => pausedEvents.push(true));
    const video = makeVideo();
    Object.defineProperty(video, "paused", { configurable: true, value: true });

    // A newly loaded source is not playing yet, so the play button must be there.
    loadHls(display, video);
    expect(pausedEvents.length).toBeGreaterThan(0);

    // Pausing an already paused element still tells the UI.
    pausedEvents.length = 0;
    display.pause();
    expect(pausedEvents).toHaveLength(1);
    display.destroy();
  });

  it("does not report a stall once playback has started", async () => {
    vi.useFakeTimers();
    try {
      const display = makeVideoElementDisplayInterface();
      const errors: DisplayError[] = [];
      display.on("error", (error) => errors.push(error));
      const video = makeVideo();
      loadHls(display, video);

      video.dispatchEvent(new Event("playing"));
      await vi.advanceTimersByTimeAsync(20000);
      expect(errors).toHaveLength(0);
      display.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rebuilds a stalled native stream when play is tapped", () => {
    const display = makeVideoElementDisplayInterface();
    const video = makeVideo();
    loadHls(display, video);
    const playMock = video.play as ReturnType<typeof vi.fn>;
    playMock.mockClear();

    // A native HLS attempt ended without media and left no source behind.
    video.removeAttribute("src");
    Object.defineProperty(video, "currentSrc", { configurable: true, value: "" });
    setMediaError(video, null);
    video.dispatchEvent(new Event("error"));

    display.play();

    expect(video.getAttribute("src")).toBe("https://media.example/master.m3u8");
    expect(playMock).toHaveBeenCalledOnce();
    display.destroy();
  });

  it("ignores sourceless error events after playback has started", () => {
    const display = makeVideoElementDisplayInterface();
    const errors: DisplayError[] = [];
    display.on("error", (error) => errors.push(error));
    const video = makeVideo();

    loadHls(display, video);
    video.dispatchEvent(new Event("loadedmetadata"));
    setMediaError(video, null);
    video.dispatchEvent(new Event("error"));

    expect(errors).toHaveLength(0);

    setMediaError(video, 3);
    video.dispatchEvent(new Event("error"));

    expect(errors).toEqual([
      {
        errorName: "MEDIA_ERR_DECODE",
        key: "player.playbackError.errors.errorDecode",
        type: "htmlvideo",
      },
    ]);
    display.destroy();
  });

  it("does not lock in a source until the browser actually starts playing it", () => {
    const display = makeVideoElementDisplayInterface();
    const started = vi.fn();
    display.on("play", started);
    const video = makeVideo();
    loadHls(display, video);
    video.dispatchEvent(new Event("play"));
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(started).not.toHaveBeenCalled();
    video.dispatchEvent(new Event("playing"));
    expect(started).toHaveBeenCalledOnce();
    display.destroy();
  });

  it("labels an unlabelled audio track with the verified audio language", () => {
    hoisted.nativeHls.value = false;
    const display = makeVideoElementDisplayInterface();
    const tracks: AudioTrack[][] = [];
    const changed: AudioTrack[] = [];
    display.on("audiotracks", (list) => tracks.push(list));
    display.on("changedaudiotrack", (track) => {
      if (track) changed.push(track);
    });
    display.setMeta({ title: "The Wire", type: MWMediaType.SERIES, originalLanguage: "en" });
    const video = makeVideo();
    loadHls(display, video);
    const hls = hoisted.hlsInstances[0] as unknown as {
      audioTracks: unknown[];
      audioTrack: number;
      emit: (event: string) => void;
    };
    hls.audioTracks = [{ id: 0, lang: "", name: "" }];
    hls.audioTrack = 0;
    hls.emit("hlsManifestLoaded");

    expect(tracks[tracks.length - 1]).toEqual([{ id: "0", label: "", language: "en" }]);
    expect(changed[changed.length - 1]).toEqual({ id: "0", label: "", language: "en" });
    display.destroy();
  });

  it("keeps original-language audio for a non-English original", () => {
    hoisted.nativeHls.value = false;
    const display = makeVideoElementDisplayInterface();
    const errors: DisplayError[] = [];
    const changed: AudioTrack[] = [];
    display.on("error", (error) => errors.push(error));
    display.on("changedaudiotrack", (track) => {
      if (track) changed.push(track);
    });
    display.setMeta({ title: "One Piece", type: MWMediaType.SERIES, originalLanguage: "ja" });
    const video = makeVideo();
    display.load({
      source: {
        type: "hls",
        url: "https://media.example/master.m3u8",
        audioProof: { language: "unknown", tracks: [] },
      },
      startAt: 0,
      automaticQuality: false,
      preferredQuality: null,
    });
    display.processVideoElement(video);
    const hls = hoisted.hlsInstances[0] as unknown as {
      audioTracks: unknown[];
      audioTrack: number;
      emit: (event: string) => void;
    };
    hls.audioTracks = [{ id: 0, lang: "ja", name: "Japanese" }];
    hls.audioTrack = 0;
    hls.emit("hlsManifestLoaded");

    expect(errors).toHaveLength(0);
    expect(changed[changed.length - 1]).toEqual({ id: "0", label: "Japanese", language: "ja" });
    display.destroy();
  });

  it("rejects a foreign-only track list for an English original", () => {
    hoisted.nativeHls.value = false;
    const display = makeVideoElementDisplayInterface();
    const errors: DisplayError[] = [];
    display.on("error", (error) => errors.push(error));
    display.setMeta({ title: "The Wire", type: MWMediaType.SERIES, originalLanguage: "en" });
    const video = makeVideo();
    loadHls(display, video);
    const hls = hoisted.hlsInstances[0] as unknown as {
      audioTracks: unknown[];
      audioTrack: number;
      emit: (event: string) => void;
    };
    hls.audioTracks = [{ id: 0, lang: "hi", name: "Hindi" }];
    hls.audioTrack = 0;
    hls.emit("hlsManifestLoaded");

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ errorName: "AudioLanguageUnavailable", key: "unverified-audio-language" });
    display.destroy();
  });

  it("keeps one error listener when the source changes", () => {
    const display = makeVideoElementDisplayInterface();
    const errors: DisplayError[] = [];
    display.on("error", (error) => errors.push(error));
    const video = makeVideo();

    loadHls(display, video);
    display.load({
      source: makeHlsSource(),
      startAt: 0,
      automaticQuality: false,
      preferredQuality: null,
    });
    video.dispatchEvent(new Event("loadedmetadata"));
    setMediaError(video, 2);
    video.dispatchEvent(new Event("error"));

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ errorName: "MEDIA_ERR_NETWORK", type: "htmlvideo" });
    display.destroy();
  });
});
