export type SourceHealthEntry = {
  success: number;
  failure: number;
  lastSuccess?: number;
  lastFailure?: number;
};

const HEALTH_STORAGE_KEY = "papitv-source-health-v1";
const MAX_COUNT = 100;
let loaded: Record<string, SourceHealthEntry> | null = null;

function canStore(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function read(): Record<string, SourceHealthEntry> {
  if (loaded) return loaded;
  loaded = {};
  if (!canStore()) return loaded;
  try {
    const raw = window.localStorage.getItem(HEALTH_STORAGE_KEY);
    if (!raw) return loaded;
    const parsed = JSON.parse(raw) as Record<string, SourceHealthEntry>;
    if (parsed && typeof parsed === "object") {
      for (const [id, entry] of Object.entries(parsed)) {
        if (!entry || typeof entry.success !== "number" || typeof entry.failure !== "number") continue;
        loaded[id] = entry;
      }
    }
  } catch {
    // Storage blocked: health still works in memory for this session.
  }
  return loaded;
}

function save() {
  if (!canStore() || !loaded) return;
  try {
    window.localStorage.setItem(HEALTH_STORAGE_KEY, JSON.stringify(loaded));
  } catch {
    // Storage full or blocked.
  }
}

/** Records how a source performed so working ones get tried first on later visits. */
export function recordSourceHealth(sourceId: string, outcome: "success" | "failure", now = Date.now()) {
  if (!sourceId) return;
  const health = read();
  const entry = health[sourceId] ?? { success: 0, failure: 0 };
  if (outcome === "success") {
    entry.success = Math.min(MAX_COUNT, entry.success + 1);
    // A source that just delivered is working now; its old failures must not
    // keep it hidden from the list (upstreams change, and earlier builds broke
    // sources that work today).
    entry.failure = 0;
    entry.lastSuccess = now;
  } else {
    entry.failure = Math.min(MAX_COUNT, entry.failure + 1);
    entry.lastFailure = now;
  }
  health[sourceId] = entry;
  save();
}

/**
 * A small ranking adjustment (-12..+15) based on real scrape outcomes.
 * Recent successes rise and recent failures sink; unknown sources stay at zero.
 */
export function sourceHealthScore(sourceId: string, now = Date.now()): number {
  const entry = read()[sourceId];
  if (!entry) return 0;
  const total = entry.success + entry.failure;
  if (total === 0) return 0;
  const rate = entry.success / total;
  const confidence = Math.min(1, total / 6);
  let score = Math.round((rate - 0.5) * 2 * 12 * confidence);
  if (entry.lastSuccess && now - entry.lastSuccess < 7 * 24 * 60 * 60 * 1000) score += 2;
  if (
    entry.lastFailure &&
    entry.lastFailure > (entry.lastSuccess ?? 0) &&
    now - entry.lastFailure < 24 * 60 * 60 * 1000
  ) {
    score -= 3;
  }
  return Math.max(-12, Math.min(15, score));
}

/**
 * The order sources are tried in and listed in: curated reliability rank plus
 * what actually happened on this device, so working sources rise and broken
 * ones drop instead of keeping a fixed place forever.
 */
export function sourcePriorityScore(sourceId: string, baseRank: number, now = Date.now()): number {
  return baseRank + sourceHealthScore(sourceId, now);
}

/**
 * Share of successful scrapes for a source, 0-100. Null when the source has
 * no history yet, so the menu can leave the number off.
 */
export function sourceReliability(sourceId: string): number | null {
  const entry = read()[sourceId];
  if (!entry) return null;
  const total = entry.success + entry.failure;
  if (total === 0) return null;
  return Math.round((entry.success / total) * 100);
}

/**
 * Known to be unreliable: more than half of its scrapes failed. A source with
 * no history yet is not judged, so new sources still get a chance.
 */
export function isUnreliableSource(sourceId: string): boolean {
  const reliability = sourceReliability(sourceId);
  return reliability !== null && reliability < 50;
}

const DEAD_SOURCE_FAILURES = 12;

/**
 * Never once produced a working stream after repeated tries. Such sources only
 * add load to every sweep, so they are skipped while other sources remain.
 */
export function isDeadSource(sourceId: string): boolean {
  const entry = read()[sourceId];
  if (!entry) return false;
  return entry.success === 0 && entry.failure >= DEAD_SOURCE_FAILURES;
}

export function resetSourceHealthForTests() {
  loaded = {};
  if (canStore()) window.localStorage.removeItem(HEALTH_STORAGE_KEY);
}
