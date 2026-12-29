import { PredictionResult, RatedTitle, TasteTitle } from "./types";

// Taste engine ported from WatchThis (mood browse v7):
// a Bayesian rating model built on top of TMDB.
//
//  1. "item KNN" over the titles you rated (mean-centred, so a 5★ neighbour of
//     a harsh rater counts more than one of a generous rater)
//  2. damped genre affinities, IDF-weighted so rare genres count more
//  3. genre-combination ("combo") match, era match
//  4. community rating prior, trusted less when only a few people voted
//  5. with no ratings yet, only the community prior applies (cold start)
//
// Everything is a 1-5 star prediction which then maps to the 0-100 match %:
// 1★ = 6%, 2★ = 24%, 3★ = 50%, 4★ = 78%, 5★ = 97% (smooth in between).

const STAR_PRIOR_MEAN = 3.5;
const STAR_PRIOR_N = 2;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function starsToPct(stars: number): number {
  const points: [number, number][] = [
    [1, 6],
    [2, 24],
    [3, 50],
    [4, 78],
    [5, 97],
  ];
  const s = clamp(stars, 1, 5);
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    if (s <= x1) return Math.round(y0 + ((y1 - y0) * (s - x0)) / (x1 - x0));
  }
  return 97;
}

// Community rating (0-10) -> expected stars for the average viewer, trusted
// more when a lot of people voted on it.
export function qualityStars(title: TasteTitle): { stars: number; w: number } {
  const rating = title.vote || 0;
  if (!rating) return { stars: 3.4, w: 0 };
  const stars = clamp(3.5 + (rating - 7.0) * 0.4, 1.5, 4.8);
  const w = title.voteCount === undefined ? 0.7 : Math.min(1, 0.25 + title.voteCount / 600);
  return { stars, w };
}

function decadeOf(title: TasteTitle): string {
  const year = title.year && title.year > 1800 ? title.year : 2000;
  return `${Math.floor(year / 10) * 10}s`;
}

function genreFingerprint(genres: number[]): string {
  return [...genres].sort((a, b) => a - b).join("+");
}

interface SparseVector {
  f: Record<string, number>;
  norm: number;
}

function featureVector(title: TasteTitle, idfOf: (feature: string) => number): SparseVector {
  const f: Record<string, number> = {};
  title.genres.forEach((genre) => {
    f[`g:${genre}`] = idfOf(`g:${genre}`);
  });
  f[`t:${title.type}`] = 0.35;
  f[`d:${decadeOf(title)}`] = 0.25;
  let sum = 0;
  Object.values(f).forEach((value) => {
    sum += value * value;
  });
  return { f, norm: Math.sqrt(sum) };
}

function sparseCos(a: SparseVector, b: SparseVector): number {
  if (!a.norm || !b.norm) return 0;
  const [small, large] = Object.keys(a.f).length <= Object.keys(b.f).length ? [a, b] : [b, a];
  let dot = 0;
  Object.keys(small.f).forEach((key) => {
    const other = large.f[key];
    if (other) dot += small.f[key] * other;
  });
  return dot / (a.norm * b.norm);
}

interface RatedVector {
  title: TasteTitle;
  stars: number;
  vec: SparseVector;
  fingerprint: string;
}

export interface PredictionContext {
  rated: RatedTitle[];
  ratedVectors: RatedVector[];
  idfOf: (feature: string) => number;
}

export function buildPredictionContext(rated: RatedTitle[], corpus: TasteTitle[]): PredictionContext {
  const usable = rated.filter((r) => Number.isFinite(r.stars) && r.stars >= 1 && r.stars <= 5);
  const all = [...corpus, ...usable.map((r) => r.title)];
  const N = Math.max(1, all.length);

  const df: Record<string, number> = {};
  all.forEach((title) => {
    const keys = new Set<string>([...title.genres.map((g) => `g:${g}`), `t:${title.type}`, `d:${decadeOf(title)}`]);
    keys.forEach((key) => {
      df[key] = (df[key] || 0) + 1;
    });
  });

  const idf: Record<string, number> = {};
  Object.keys(df).forEach((key) => {
    idf[key] = Math.log(1 + N / df[key]);
  });

  const idfOf = (feature: string) => (idf[feature] !== undefined ? idf[feature] : Math.log(1 + N / 2));

  return {
    rated: usable,
    ratedVectors: usable.map((r) => ({
      title: r.title,
      stars: r.stars,
      vec: featureVector(r.title, idfOf),
      fingerprint: genreFingerprint(r.title.genres),
    })),
    idfOf,
  };
}

export function predictTitle(candidate: TasteTitle, ctx: PredictionContext): PredictionResult {
  const rated = ctx.rated;
  const totalRated = rated.length;
  const quality = qualityStars(candidate);
  const candidateVector = featureVector(candidate, ctx.idfOf);

  // ── PERSONAL BASELINE: your mean (damped toward a sane prior) ──
  const sum = rated.reduce((total, r) => total + r.stars, 0);
  const mu = (sum + STAR_PRIOR_MEAN * STAR_PRIOR_N) / (totalRated + STAR_PRIOR_N);

  const candGenres = candidate.genres;
  const candFingerprint = genreFingerprint(candGenres);

  // ── SIGNAL 1: Item KNN (mean-centred) ──
  const neighbors = ctx.ratedVectors
    .map((rv) => {
      let sim = sparseCos(candidateVector, rv.vec);
      if (rv.fingerprint === candFingerprint) sim += 0.08;
      return { stars: rv.stars, sim };
    })
    .sort((a, b) => b.sim - a.sim);

  const K = Math.min(Math.max(4, Math.ceil(totalRated * 0.4)), 14);
  const topK = neighbors.slice(0, K).filter((n) => n.sim > 0.08);
  let knnPred = mu;
  let knnW = 0;
  if (topK.length) {
    let num = 0;
    let den = 0;
    topK.forEach((n) => {
      const w = n.sim ** 3;
      num += w * (n.stars - mu);
      den += w;
    });
    const damp = 0.12; // few/weak neighbours -> stay near your mean
    knnPred = mu + num / (den + damp);
    knnW = Math.min(1, den * 3) * 4.0;
  }

  // Damped residual of a feature: how far the ratings of titles carrying it
  // sit from your mean. pairs: [stars, weight].
  const devOf = (pairs: [number, number][], damp: number) => {
    let s = 0;
    let w = 0;
    pairs.forEach(([stars, weight]) => {
      s += (stars - mu) * weight;
      w += weight;
    });
    return { dev: s / (w + damp), n: w };
  };

  // ── SIGNAL 2: Genre affinities (IDF-weighted residuals) ──
  let gSum = 0;
  let gWt = 0;
  candGenres.forEach((genre) => {
    const pairs: [number, number][] = [];
    rated.forEach((r) => {
      if (r.title.genres.includes(genre)) pairs.push([r.stars, 1]);
    });
    const { dev } = devOf(pairs, 1.5);
    const w = ctx.idfOf(`g:${genre}`);
    gSum += dev * w;
    gWt += w;
  });
  let genreMatches = 0;
  rated.forEach((r) => {
    if (r.title.genres.some((genre) => candGenres.includes(genre))) genreMatches += 1;
  });
  const genreEvidence = gWt ? Math.min(1, genreMatches / 6) : 0;
  const genrePred = mu + (gWt ? gSum / gWt : 0);

  // ── SIGNAL 3: Genre combination ("combo") ──
  const comboPairs: [number, number][] = [];
  rated.forEach((r) => {
    const otherGenres = r.title.genres;
    if (genreFingerprint(otherGenres) === candFingerprint) {
      comboPairs.push([r.stars, 1.0]);
      return;
    }
    const overlap = candGenres.filter((genre) => otherGenres.includes(genre)).length;
    const total = new Set([...candGenres, ...otherGenres]).size;
    if (total && overlap / total >= 0.6) comboPairs.push([r.stars, 0.6]);
  });
  const combo = devOf(comboPairs, 1.5);
  const comboPred = mu + combo.dev;

  // ── SIGNAL 4: Era ──
  const candDecade = decadeOf(candidate);
  const eraPairs: [number, number][] = [];
  rated.forEach((r) => {
    if (decadeOf(r.title) === candDecade) eraPairs.push([r.stars, 1]);
  });
  const era = devOf(eraPairs, 3);
  const eraW = eraPairs.length >= 3 ? Math.min(0.5, eraPairs.length / 12) : 0;
  const eraPred = mu + era.dev;

  // ── PERSONAL DELTA: weighted mean of how far the taste signals push this
  // title away from your own average rating. Zero when there is no signal,
  // which is exactly the cold start (no ratings yet) ──
  const personalSignals = [
    { pred: knnPred, w: knnW },
    { pred: genrePred, w: genreEvidence * 2.0 },
    { pred: comboPred, w: Math.min(1, combo.n / 3) * 2.2 },
    { pred: eraPred, w: eraW * 0.6 },
  ];
  let personalWeight = 0;
  let personalSum = 0;
  personalSignals.forEach((signal) => {
    if (signal.w > 0) {
      personalSum += (signal.pred - mu) * signal.w;
      personalWeight += signal.w;
    }
  });
  const personalDelta = personalWeight > 0 ? personalSum / personalWeight : 0;

  // ── COMMUNITY QUALITY: how far the rating sits from the average title's
  // 3.5★, trusted less when only a few people voted ──
  const qualityDelta = (quality.stars - 3.5) * (0.35 + 0.65 * quality.w);

  // Final 1-5 prediction on a fixed scale (3.4★ = a completely average title,
  // which is 60% on the match scale). Your own taste signals carry more
  // weight as you rate more titles.
  const starScale = 1.0 + Math.min(0.6, totalRated / 15);
  const pred = clamp(3.4 + 1.05 * personalDelta * starScale + 0.8 * qualityDelta, 1, 5);

  return {
    pct: starsToPct(pred),
    stars: pred,
    predStars: Math.round(pred),
    confidence: Math.min(100, Math.round((Math.min(totalRated, 20) / 20) * 100)),
  };
}

// Maximal Marginal Relevance: re-rank so a shelf doesn't show 10 near
// identical titles in a row. lambda 1 = pure relevance.
export function diversifyTitles<T extends { title: TasteTitle; matchPct: number }>(
  items: T[],
  count: number,
  ctx: PredictionContext,
  lambda = 0.78,
): T[] {
  const pool = items.slice(0, 90).map((item) => ({
    item,
    vec: featureVector(item.title, ctx.idfOf),
  }));
  const chosen: typeof pool = [];

  while (chosen.length < count && pool.length) {
    let bestIndex = 0;
    let bestValue = -Infinity;
    pool.forEach((cand, index) => {
      let maxSim = 0;
      chosen.forEach((picked) => {
        const sim = sparseCos(cand.vec, picked.vec);
        if (sim > maxSim) maxSim = sim;
      });
      const value = lambda * cand.item.matchPct - (1 - lambda) * maxSim * 100;
      if (value > bestValue) {
        bestValue = value;
        bestIndex = index;
      }
    });
    chosen.push(pool.splice(bestIndex, 1)[0]);
  }

  return chosen.map((entry) => entry.item);
}
