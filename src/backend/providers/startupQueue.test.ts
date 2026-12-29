import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlayableRunOutput } from "./runBest";
import { recordSourceHealth, resetSourceHealthForTests } from "./sourceHealth";
import { createStartupQueue } from "./startupQueue";

const candidate = (sourceId: string, file: string) => ({
  sourceId, stream: { type: "hls", playlist: `https://media.example/${file}.m3u8` },
}) as PlayableRunOutput;

describe("startup fallback", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("prefers an independent source, then a different quality, without repeating a failed URL", () => {
    const queue = createStartupQueue();
    const primary = candidate("first", "1080");
    const mirror = candidate("first", "720");
    const backup = candidate("other", "480");
    queue.add(primary);
    queue.add(mirror);
    queue.markTried(primary);
    queue.add(candidate("duplicate", "1080"));
    queue.add(backup);
    const onReady = vi.fn();
    queue.next("first", onReady);
    expect(onReady).toHaveBeenCalledWith(backup);
    queue.markTried(backup);
    queue.next("other", onReady);
    expect(onReady).toHaveBeenLastCalledWith(mirror);
  });

  it("waits for a slow backup but stops on playback or navigation", () => {
    vi.useFakeTimers();
    const queue = createStartupQueue();
    const onReady = vi.fn();
    const cancel = queue.next("first", onReady);
    cancel();
    queue.add(candidate("second", "backup"));
    queue.close();
    queue.add(candidate("third", "late"));
    vi.runAllTimers();
    expect(onReady).not.toHaveBeenCalled();
  });

  it("takes a late result once and times out if no more arrive", () => {
    vi.useFakeTimers();
    const queue = createStartupQueue();
    const onReady = vi.fn();
    queue.next("first", onReady);
    const backup = candidate("second", "backup");
    queue.add(backup);
    queue.markTried(backup);
    queue.next("second", onReady);
    vi.advanceTimersByTime(8000);
    expect(onReady.mock.calls).toEqual([[backup], [null]]);
  });

  it("hands back no source when a pending recovery is closed", () => {
    vi.useFakeTimers();
    const queue = createStartupQueue();
    const onReady = vi.fn();
    queue.next("first", onReady);
    expect(onReady).not.toHaveBeenCalled();
    queue.close();
    expect(onReady).toHaveBeenCalledWith(null);
  });

  it("skips a poorly performing source when a reliable backup is waiting", () => {
    resetSourceHealthForTests();
    for (let i = 0; i < 8; i += 1) recordSourceHealth("flaky", "failure");
    const queue = createStartupQueue();
    const flaky = candidate("flaky", "1080");
    const solid = candidate("solid", "720");
    queue.add(flaky);
    queue.add(solid);
    const onReady = vi.fn();
    queue.next("first", onReady);
    expect(onReady).toHaveBeenCalledWith(solid);
    resetSourceHealthForTests();
  });

  it("hands over to the backup source with the highest reliability rank", () => {
    const queue = createStartupQueue();
    const lower = { ...candidate("lower", "720"), sourceRank: 600 } as PlayableRunOutput;
    const higher = { ...candidate("higher", "480"), sourceRank: 900 } as PlayableRunOutput;
    queue.add(lower);
    queue.add(higher);
    const onReady = vi.fn();
    queue.next("failed", onReady);
    expect(onReady).toHaveBeenCalledWith(higher);
  });
});
