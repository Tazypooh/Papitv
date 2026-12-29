import { describe, expect, it } from "vitest";

import { AudioState, audioTrackMode, isDubAudio } from "@/components/player/utils/audioMode";
import { AudioTrack } from "@/stores/player/slices/source";

function hlsSource(language: "en" | "unknown", tracks: Array<{ id: string; language: string }> = []): AudioState["source"] {
  return { type: "hls", url: "https://media.example/master.m3u8", audioProof: { language, tracks } };
}

function track(language: string, label = "", id = language): AudioTrack {
  return { id, language, label };
}

function state(overrides: Partial<AudioState>): AudioState {
  return {
    sourceId: "vidzee",
    source: hlsSource("unknown"),
    audioTracks: [],
    currentAudioTrack: null,
    ...overrides,
  };
}

describe("audio mode detection", () => {
  it("reads the selected track's language", () => {
    expect(audioTrackMode(track("en", "English"))).toBe("dub");
    expect(audioTrackMode(track("eng"))).toBe("dub");
    expect(audioTrackMode(track("jpn", "Japanese"))).toBe("sub");
    expect(audioTrackMode(track("Japanese"))).toBe("sub");
    expect(audioTrackMode(track("und"))).toBeNull();
  });

  it("labels a dub stream as dub even when the source id says sub", () => {
    expect(
      isDubAudio(
        state({
          sourceId: "zensub",
          source: hlsSource("en", [{ id: "0", language: "en" }]),
          audioTracks: [track("en", "English")],
          currentAudioTrack: track("en", "English"),
        }),
      ),
    ).toBe(true);
  });

  it("labels a sub stream as sub even when the source id says dub", () => {
    expect(
      isDubAudio(
        state({
          sourceId: "zendub",
          source: hlsSource("unknown"),
          audioTracks: [track("jpn", "Japanese")],
          currentAudioTrack: track("jpn", "Japanese"),
        }),
      ),
    ).toBe(false);
  });

  it("falls back to the audio proof when tracks carry no language", () => {
    expect(
      isDubAudio(
        state({
          sourceId: "vidzee",
          source: hlsSource("en"),
          audioTracks: [track("unknown", "", "0")],
          currentAudioTrack: track("unknown", "", "0"),
        }),
      ),
    ).toBe(true);
    expect(
      isDubAudio(
        state({
          sourceId: "vidzee",
          source: hlsSource("unknown"),
          audioTracks: [track("unknown", "", "0")],
          currentAudioTrack: track("unknown", "", "0"),
        }),
      ),
    ).toBe(false);
  });

  it("uses a multi-language track list when nothing is selected yet", () => {
    expect(isDubAudio(state({ audioTracks: [track("en", "English", "0"), track("jpn", "Japanese", "1")] }))).toBe(true);
    expect(isDubAudio(state({ audioTracks: [track("jpn", "Japanese", "0")] }))).toBe(false);
  });

  it("uses the source id only when there is no audio information at all", () => {
    expect(isDubAudio(state({ sourceId: "zendub", source: null }))).toBe(true);
    expect(isDubAudio(state({ sourceId: "zensub", source: null }))).toBe(false);
  });
});
