export interface WordSyncCue {
  end: number;
  start: number;
  text: string;
}

export interface AsrWord {
  end: number;
  start: number;
  text: string;
}

export interface WordSyncMatch {
  confidence: number;
  cueCount: number;
  delay: number;
  rawDelay: number;
  spread: number;
  wordCount: number;
}

type NormalizedAsrWord = {
  end: number;
  start: number;
  token: string;
};

type CueTokens = {
  cue: WordSyncCue;
  tokens: string[];
};

type CueCandidate = {
  matched: number;
  offset: number;
  score: number;
};

const MIN_CUE_TOKENS = 2;
const MIN_MATCHED_TOKENS = 2;
const MIN_MATCH_COVERAGE = 0.4;
const CLUSTER_WIDTH_SECONDS = 1.2;
const INLIER_RADIUS_SECONDS = 0.55;
const MAX_SPREAD_SECONDS = 0.45;
const MIN_INLIER_CUES = 1;
const MIN_INLIER_WORDS = 6;
const GAP_PENALTY = -1.0;

function normalizeToken(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z]/g, "");
}

function tokenizeText(text: string): { cleanStart: boolean; tokens: string[] } {
  const trimmed = text.replace(/<[^>]*>/g, " ").trim();
  const cleanStart = trimmed.length > 0 && !/^[\[(\u266a]/.test(trimmed);
  const cleaned = trimmed
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\{[^}]*\}/g, " ");
  const tokens = cleaned
    .split(/[^A-Za-z0-9']+/)
    .map(normalizeToken)
    .filter((token) => token.length > 0);
  return { cleanStart, tokens };
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  if (i < a.length || j < b.length) edits += 1;
  return edits <= 1;
}

function soundex(token: string): string {
  const map: Record<string, string> = {
    b: "1", f: "1", p: "1", v: "1",
    c: "2", g: "2", j: "2", k: "2", q: "2", s: "2", x: "2", z: "2",
    d: "3", t: "3",
    l: "4",
    m: "5", n: "5",
    r: "6",
  };
  let code = token[0] ?? "";
  let previous = map[token[0]] ?? "";
  for (let index = 1; index < token.length && code.length < 4; index += 1) {
    const digit = map[token[index]] ?? "";
    if (digit && digit !== previous) code += digit;
    if (token[index] !== "h" && token[index] !== "w") previous = digit;
  }
  return code.padEnd(4, "0");
}

function tokenMatchScore(a: string, b: string): number {
  if (a === b) {
    if (a.length >= 5) return 3;
    if (a.length >= 3) return 2.5;
    return 2;
  }
  if (a.length >= 4 && b.length >= 4) {
    if (editDistanceAtMostOne(a, b)) return 1.5;
    if (soundex(a) === soundex(b)) return 1.25;
  }
  return -1.5;
}

function buildCueTokens(cues: WordSyncCue[]): CueTokens[] {
  const built: CueTokens[] = [];
  for (const cue of cues) {
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start) continue;
    if (typeof cue.text !== "string" || cue.text.length === 0) continue;
    const { cleanStart, tokens } = tokenizeText(cue.text);
    if (!cleanStart || tokens.length < MIN_CUE_TOKENS) continue;
    const letters = tokens.reduce((total, token) => total + token.length, 0);
    if (letters < 5) continue;
    built.push({ cue, tokens });
  }
  return built;
}

function buildAsrTokens(words: AsrWord[]): NormalizedAsrWord[] {
  const tokens: NormalizedAsrWord[] = [];
  for (const word of words) {
    if (!word || !Number.isFinite(word.start) || !Number.isFinite(word.end)) continue;
    if (typeof word.text !== "string") continue;
    const raw = word.text.trim();
    if (!raw || raw.startsWith("[") || raw.startsWith("(")) continue;
    const pieces = raw
      .replace(/<[^>]*>/g, " ")
      .split(/[^A-Za-z0-9']+/)
      .map(normalizeToken)
      .filter((token) => token.length > 0);
    if (pieces.length === 0) continue;
    const duration = Math.max(0, word.end - word.start);
    for (let index = 0; index < pieces.length; index += 1) {
      const start = word.start + (duration * index) / pieces.length;
      const end = word.start + (duration * (index + 1)) / pieces.length;
      tokens.push({ token: pieces[index], start, end });
    }
  }
  return tokens;
}

function alignCueToAsr(cueTokens: string[], asrTokens: NormalizedAsrWord[]): CueCandidate | null {
  const m = cueTokens.length;
  const n = asrTokens.length;
  if (m < MIN_CUE_TOKENS || n === 0) return null;
  const width = n + 1;
  const scores = new Float32Array((m + 1) * width);
  const trace = new Uint8Array((m + 1) * width);
  let bestScore = 0;
  let bestI = 0;
  let bestJ = 0;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const match = tokenMatchScore(cueTokens[i - 1], asrTokens[j - 1].token);
      const diag = scores[(i - 1) * width + j - 1] + match;
      const up = scores[(i - 1) * width + j] + GAP_PENALTY;
      const left = scores[i * width + j - 1] + GAP_PENALTY;
      let value = 0;
      let direction = 0;
      if (diag > value) {
        value = diag;
        direction = 1;
      }
      if (up > value) {
        value = up;
        direction = 2;
      }
      if (left > value) {
        value = left;
        direction = 3;
      }
      scores[i * width + j] = value;
      trace[i * width + j] = direction;
      if (value > bestScore + 1e-6) {
        bestScore = value;
        bestI = i;
        bestJ = j;
      }
    }
  }
  if (bestScore <= 0) return null;

  let i = bestI;
  let j = bestJ;
  const pairs: Array<{ ai: number; ci: number }> = [];
  while (i > 0 && j > 0) {
    const direction = trace[i * width + j];
    if (direction === 0) break;
    if (direction === 1) {
      if (tokenMatchScore(cueTokens[i - 1], asrTokens[j - 1].token) > 0) {
        pairs.push({ ci: i - 1, ai: j - 1 });
      }
      i -= 1;
      j -= 1;
    } else if (direction === 2) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  pairs.reverse();
  if (pairs.length < MIN_MATCHED_TOKENS) return null;
  const first = pairs[0];
  const last = pairs[pairs.length - 1];
  if (first.ci !== 0) return null;
  if (pairs.length / m < MIN_MATCH_COVERAGE) return null;
  if (last.ci < Math.min(m - 1, 1)) return null;
  return {
    matched: pairs.length,
    offset: asrTokens[first.ai].start,
    score: bestScore,
  };
}

function weightedMedian(entries: Array<{ offset: number; weight: number }>): number {
  const ordered = [...entries].sort((a, b) => a.offset - b.offset);
  const totalWeight = ordered.reduce((total, entry) => total + entry.weight, 0);
  if (totalWeight <= 0) return ordered[0]?.offset ?? 0;
  let cumulative = 0;
  for (const entry of ordered) {
    cumulative += entry.weight;
    if (cumulative >= totalWeight / 2) return entry.offset;
  }
  return ordered[ordered.length - 1].offset;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/**
 * Matches a transcript's word timestamps against the whole subtitle script and
 * returns the delay that lines the first word of each matched cue up with the
 * spoken word. Cue start times are the only subtitle timestamps used, so the
 * result is independent of any delay that is currently applied.
 */
export function findDelayFromTranscript(
  cues: WordSyncCue[],
  asrWords: AsrWord[],
  clipStart: number = 0,
): WordSyncMatch | null {
  if (!Array.isArray(cues) || !Array.isArray(asrWords)) return null;
  const cueTokens = buildCueTokens(cues);
  if (cueTokens.length === 0) return null;
  const localTokens = buildAsrTokens(asrWords);
  if (localTokens.length < 4) return null;
  const asrTokens = localTokens.map((word) => ({
    ...word,
    start: word.start + clipStart,
    end: word.end + clipStart,
  }));

  const candidates: CueCandidate[] = [];
  for (const { cue, tokens } of cueTokens) {
    const aligned = alignCueToAsr(tokens, asrTokens);
    if (!aligned) continue;
    candidates.push({
      matched: aligned.matched,
      offset: aligned.offset - cue.start,
      score: aligned.score,
    });
  }
  if (candidates.length < MIN_INLIER_CUES) return null;
  candidates.sort((a, b) => a.offset - b.offset);

  let bestCluster: CueCandidate[] = [];
  let bestWeight = 0;
  let left = 0;
  let weight = 0;
  for (let right = 0; right < candidates.length; right += 1) {
    weight += candidates[right].matched;
    while (candidates[right].offset - candidates[left].offset > CLUSTER_WIDTH_SECONDS && left <= right) {
      weight -= candidates[left].matched;
      left += 1;
    }
    if (weight > bestWeight || (Math.abs(weight - bestWeight) < 1e-6 && right - left + 1 > bestCluster.length)) {
      bestWeight = weight;
      bestCluster = candidates.slice(left, right + 1);
    }
  }
  if (bestCluster.length < MIN_INLIER_CUES) return null;

  const initialMedian = weightedMedian(
    bestCluster.map((candidate) => ({ offset: candidate.offset, weight: candidate.matched })),
  );
  const inliers = bestCluster.filter(
    (candidate) => Math.abs(candidate.offset - initialMedian) <= INLIER_RADIUS_SECONDS,
  );
  if (inliers.length < MIN_INLIER_CUES) return null;
  const wordCount = inliers.reduce((total, candidate) => total + candidate.matched, 0);
  if (wordCount < MIN_INLIER_WORDS) return null;

  const rawDelay = weightedMedian(
    inliers.map((candidate) => ({ offset: candidate.offset, weight: candidate.matched })),
  );
  const offsets = inliers.map((candidate) => candidate.offset);
  const absoluteDeviations = offsets.map((offset) => Math.abs(offset - rawDelay));
  const spread = median(absoluteDeviations);
  if (spread > MAX_SPREAD_SECONDS) return null;

  const clusterKeys = new Set(inliers);
  let outsideWeight = 0;
  for (const candidate of candidates) {
    if (clusterKeys.has(candidate)) continue;
    if (Math.abs(candidate.offset - rawDelay) > CLUSTER_WIDTH_SECONDS + INLIER_RADIUS_SECONDS) {
      outsideWeight += candidate.matched;
    }
  }
  const dominance = Math.max(0, 1 - outsideWeight / Math.max(wordCount, 1));
  if (dominance < 0.45) return null;

  const cueScore = Math.min(1, inliers.length / 5);
  const wordScore = Math.min(1, wordCount / 15);
  const tightness = Math.max(0, 1 - spread / MAX_SPREAD_SECONDS);
  const confidence = Math.max(
    0,
    Math.min(1, cueScore * 0.3 + wordScore * 0.35 + tightness * 0.2 + dominance * 0.15),
  );
  if (confidence < 0.35) return null;
  if (inliers.length === 1 && wordCount < 8) return null;
  return {
    confidence,
    cueCount: inliers.length,
    delay: Math.round(rawDelay * 10) / 10,
    rawDelay,
    spread,
    wordCount,
  };
}

export function combineTranscriptMatches(matches: WordSyncMatch[]): WordSyncMatch | null {
  const valid = matches.filter(
    (match) => match && Number.isFinite(match.rawDelay) && match.confidence >= 0.35,
  );
  if (valid.length < 2) return null;
  let bestGroup: WordSyncMatch[] = [];
  let bestWeight = 0;
  for (const anchor of valid) {
    const group = valid.filter((match) => Math.abs(match.rawDelay - anchor.rawDelay) <= 0.4);
    const weight = group.reduce((total, match) => total + match.cueCount + match.wordCount / 2, 0);
    if (weight > bestWeight) {
      bestWeight = weight;
      bestGroup = group;
    }
  }
  if (bestGroup.length < 2) return null;
  const rawDelay = weightedMedian(
    bestGroup.map((match) => ({ offset: match.rawDelay, weight: match.cueCount + match.wordCount / 2 })),
  );
  const offsets = bestGroup.map((match) => match.rawDelay);
  const spread = median(offsets.map((offset) => Math.abs(offset - rawDelay)));
  if (spread > 0.25) return null;
  const cueCount = bestGroup.reduce((total, match) => total + match.cueCount, 0);
  const wordCount = bestGroup.reduce((total, match) => total + match.wordCount, 0);
  const confidence = Math.max(
    0,
    Math.min(
      1,
      bestGroup.reduce((total, match) => total + match.confidence, 0) / bestGroup.length + (bestGroup.length >= 3 ? 0.05 : 0),
    ),
  );
  const rounded = Math.round(rawDelay * 10) / 10;
  return {
    confidence,
    cueCount,
    delay: rounded === 0 ? 0 : rounded,
    rawDelay,
    spread,
    wordCount,
  };
}
