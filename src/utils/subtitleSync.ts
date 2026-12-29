import { PcmClip, encodeWavPcm16 } from "@/utils/audioPcm";
import {
  AsrWord,
  combineTranscriptMatches,
  findDelayFromTranscript,
  WordSyncCue,
  WordSyncMatch,
} from "@/utils/subtitleWordSync";

export const SYNC_CLIP_SECONDS = 18;
const MAX_SYNC_WINDOWS = 3;
const TRANSCRIBE_TIMEOUT_MS = 15_000;

export type SubtitleCue = WordSyncCue;
export type SubtitleSyncMatch = WordSyncMatch;

export type SyncAudioSource = {
  audioForWindow(windowStart: number, windowSeconds: number, language?: string): Promise<PcmClip | null>;
  playlistRange?(language?: string): Promise<{ end: number; endList: boolean; start: number } | null>;
};

type SyncWindow = { end: number; start: number };

function inMediaRange(window: SyncWindow, range: { end: number; start: number } | null): boolean {
  if (!range) return true;
  return window.start >= range.start - 0.25 && window.start + SYNC_CLIP_SECONDS <= range.end + 0.75;
}

function clampWindowStart(start: number, range: { end: number; start: number }): number {
  const maxStart = Math.max(range.start, range.end - SYNC_CLIP_SECONDS);
  return Math.max(range.start, Math.min(maxStart, start));
}

/** Stretches with the most dialogue cues, scored so dense dialogue wins. */
function captionHotWindows(
  cues: SubtitleCue[],
  range: { end: number; start: number } | null,
): SyncWindow[] {
  const scored: Array<{ end: number; score: number; start: number }> = [];
  const sorted = cues
    .filter((cue) => Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start)
    .sort((a, b) => a.start - b.start);
  let first = 0;
  let last = 0;
  for (let index = 0; index < sorted.length; index += 1) {
    const anchor = sorted[index];
    const start = Math.max(0, anchor.start - 1);
    const end = start + SYNC_CLIP_SECONDS;
    while (first < sorted.length && sorted[first].end <= start) first += 1;
    if (last < first) last = first;
    while (last < sorted.length && sorted[last].start < end) last += 1;
    let count = 0;
    let overlapSeconds = 0;
    for (let cursor = first; cursor < last; cursor += 1) {
      const cue = sorted[cursor];
      const overlap = Math.min(cue.end, end) - Math.max(cue.start, start);
      if (overlap > 0.1) {
        overlapSeconds += overlap;
        count += 1;
      }
    }
    if (count < 2 || overlapSeconds < 3) continue;
    scored.push({
      end,
      start,
      score: overlapSeconds * (1 - overlapSeconds / SYNC_CLIP_SECONDS),
    });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored
    .filter((window) => inMediaRange(window, range))
    .map(({ end, start }) => ({ end, start }));
}

function buildSyncWindows(
  cues: SubtitleCue[],
  range: { end: number; start: number } | null,
  hintTime?: number,
): SyncWindow[] {
  const windows: SyncWindow[] = [];
  const add = (start: number, minGap: number) => {
    if (!Number.isFinite(start)) return;
    if (windows.some((existing) => Math.abs(existing.start - start) < minGap)) return;
    windows.push({ end: start + SYNC_CLIP_SECONDS, start });
  };

  if (range && Number.isFinite(hintTime)) {
    const start = clampWindowStart((hintTime as number) - 2, range);
    add(start, 1);
  }
  for (const window of captionHotWindows(cues, range).slice(0, 2)) {
    add(window.start, SYNC_CLIP_SECONDS * 0.6);
    if (windows.length >= MAX_SYNC_WINDOWS) break;
  }
  if (range && range.end - range.start > SYNC_CLIP_SECONDS) {
    for (const fraction of [0.16, 0.4, 0.64, 0.88]) {
      const start = clampWindowStart(
        range.start + (range.end - range.start - SYNC_CLIP_SECONDS) * fraction,
        range,
      );
      add(start, SYNC_CLIP_SECONDS * 0.6);
      if (windows.length >= MAX_SYNC_WINDOWS) break;
    }
  }
  if (range && windows.length < 2 && range.end - range.start >= SYNC_CLIP_SECONDS + 1) {
    add(range.start, 1);
    add(clampWindowStart(range.end - SYNC_CLIP_SECONDS, range), 1);
  }
  return windows.slice(0, MAX_SYNC_WINDOWS);
}

async function transcribeClip(clip: PcmClip, language: string | undefined): Promise<AsrWord[]> {
  const wav = encodeWavPcm16(clip.samples, clip.sampleRate);
  const url = new URL("/api/transcribe", window.location.origin);
  const lang = (language ?? "").trim();
  if (lang) url.searchParams.set("language", lang);

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeout = globalThis.setTimeout(() => controller?.abort(), TRANSCRIBE_TIMEOUT_MS);
  try {
    const response = await fetch(url.toString(), {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: wav,
      signal: controller?.signal,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Transcription failed (${response.status})${text ? `: ${text.slice(0, 160)}` : ""}`);
    }
    const data = (await response.json()) as {
      words?: Array<{ end?: number; start?: number; text?: string; word?: string }>;
    };
    const words: AsrWord[] = [];
    for (const item of data.words ?? []) {
      const text =
        typeof item.word === "string" ? item.word : typeof item.text === "string" ? item.text : "";
      const start = Number(item.start);
      const end = Number(item.end);
      if (text && Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        words.push({ end, start, text });
      }
    }
    return words;
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

/**
 * Finds the subtitle delay by transcribing a short clip of the playing audio
 * and matching the spoken words against the full subtitle script. No model is
 * downloaded into the browser; only a small 16 kHz WAV is posted to the API.
 */
export async function computeSubtitleSyncDelay(
  source: SyncAudioSource,
  cues: SubtitleCue[],
  language: string | undefined,
  isCancelled: () => boolean,
  hintTime?: number,
  allowSingle = false,
): Promise<SubtitleSyncMatch | null> {
  let range: { end: number; start: number } | null = null;
  try {
    const info = await source.playlistRange?.(language);
    if (info) range = { end: info.end, start: info.start };
  } catch {
    range = null;
  }
  if (isCancelled()) return null;
  const windows = buildSyncWindows(cues, range, hintTime);
  const matches: WordSyncMatch[] = [];
  const minSingleConfidence = allowSingle ? 0.45 : 0.5;

  for (const window of windows) {
    if (isCancelled()) return null;
    const clip = await source.audioForWindow(window.start, SYNC_CLIP_SECONDS, language).catch(() => null);
    if (isCancelled()) return null;
    if (!clip) continue;

    let words: AsrWord[];
    try {
      words = await transcribeClip(clip, language);
    } catch {
      return null;
    }
    if (isCancelled()) return null;
    if (words.length === 0) continue;

    const match = findDelayFromTranscript(cues, words, clip.start);
    if (!match) continue;
    matches.push(match);
    if (match.confidence >= minSingleConfidence) return match;
    const combined = combineTranscriptMatches(matches);
    if (combined && combined.confidence >= minSingleConfidence) return combined;
  }
  return combineTranscriptMatches(matches);
}
