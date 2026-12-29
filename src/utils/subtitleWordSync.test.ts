import { describe, expect, it } from "vitest";

import {
  AsrWord,
  combineTranscriptMatches,
  findDelayFromTranscript,
  WordSyncCue,
  WordSyncMatch,
} from "@/utils/subtitleWordSync";

const scriptCues: WordSyncCue[] = [
  { start: 10, end: 13, text: "The quick brown fox jumps" },
  { start: 16, end: 19, text: "over the lazy sleeping dog" },
  { start: 22, end: 25, text: "and then it runs away fast" },
];

function asrWordsFromCues(cues: WordSyncCue[], audioTimeShift: number): AsrWord[] {
  const words: AsrWord[] = [];
  for (const cue of cues) {
    const tokens = cue.text.split(/\s+/).filter(Boolean);
    const span = (cue.end - cue.start) / tokens.length;
    tokens.forEach((text, index) => {
      words.push({
        end: cue.start + span * (index + 1) + audioTimeShift,
        start: cue.start + span * index + audioTimeShift,
        text,
      });
    });
  }
  return words;
}

describe("word-level subtitle matching", () => {
  it("recognises subtitles that already line up", () => {
    const match = findDelayFromTranscript(scriptCues, asrWordsFromCues(scriptCues, 0), 0);
    expect(match).not.toBeNull();
    expect(match!.delay).toBeCloseTo(0, 1);
    expect(match!.cueCount).toBeGreaterThanOrEqual(2);
  });

  it("measures a positive delay when subtitles show early", () => {
    const match = findDelayFromTranscript(scriptCues, asrWordsFromCues(scriptCues, 2), 0);
    expect(match).not.toBeNull();
    expect(match!.delay).toBeCloseTo(2, 1);
  });

  it("measures a negative delay when subtitles show late", () => {
    const match = findDelayFromTranscript(scriptCues, asrWordsFromCues(scriptCues, -1.5), 0);
    expect(match).not.toBeNull();
    expect(match!.delay).toBeCloseTo(-1.5, 1);
  });

  it("accounts for the clip start time", () => {
    const match = findDelayFromTranscript(scriptCues, asrWordsFromCues(scriptCues, -100), 100);
    expect(match).not.toBeNull();
    expect(match!.delay).toBeCloseTo(0, 1);
  });

  it("requires two clips to agree before combining", () => {
    const make = (rawDelay: number): WordSyncMatch => ({
      confidence: 0.8,
      cueCount: 4,
      delay: rawDelay,
      rawDelay,
      spread: 0.05,
      wordCount: 12,
    });
    expect(combineTranscriptMatches([make(1)])).toBeNull();
    expect(combineTranscriptMatches([make(1), make(3)])).toBeNull();
    const combined = combineTranscriptMatches([make(1.5), make(1.7)]);
    expect(combined).not.toBeNull();
    expect(combined!.delay).toBeGreaterThanOrEqual(1.5);
    expect(combined!.delay).toBeLessThanOrEqual(1.7);
  });
});
