import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { mediaItemToId } from "@/backend/metadata/tmdb";
import { loadTrendingTrailer, TrendingTrailer } from "@/backend/metadata/trailers";

// Roku City-style skyline under the hero. The city lights up with stars, a
// moon and rows of buildings, a billboard on a tower at the top left cycles
// through trending trailers on its own, and the title is spelled out by the
// sky's own stars, which leave their spots to form the letters and then go
// back home again.

const START_DELAY_MS = 700;
// Let stars gather and disperse, with a two-second black pause in between.
const TITLE_FORM_MS = 2200;
const TITLE_HOLD_MS = 10000;
const TITLE_DISPERSE_MS = 1800;
const BOARD_BLACK_MS = 1800;
const ROTATE_MS = TITLE_FORM_MS + TITLE_HOLD_MS + TITLE_DISPERSE_MS + BOARD_BLACK_MS;
const PREFETCH_LEAD_MS = 3000;
const NEXT_RETRY_MS = 6000;
const VIDEO_SHOW_DELAY_MS = 250;
// Let the title wait for the trailer to actually start playing (or this cap)
// before the stars take off, so video startup never shares a frame with them.
const PLAYER_START_DELAY_MS = 60;
const TITLE_START_TIMEOUT_MS = 1400;
const PLAYER_SETTLE_MS = 150;
const FADE_OUT_MS = 480;
const FADE_IN_MS = 1200;
const SEEN_LIMIT = 16;
const YOUTUBE_API_URL = "https://www.youtube.com/iframe_api";

interface YouTubePlayer {
  destroy: () => void;
  mute: () => void;
  playVideo: () => void;
  pauseVideo: () => void;
  getPlayerState?: () => number;
  getIframe?: () => HTMLIFrameElement;
}

interface YouTubePlayerOptions {
  width?: string;
  height?: string;
  videoId?: string;
  playerVars?: Record<string, string | number>;
  events?: {
    onReady?: (event: { target: YouTubePlayer }) => void;
    onStateChange?: (event: { data: number; target: YouTubePlayer }) => void;
    onError?: (event: { data: number }) => void;
  };
}

interface YouTubeApi {
  Player: new (element: HTMLElement, options: YouTubePlayerOptions) => YouTubePlayer;
}

declare global {
  interface Window {
    YT?: YouTubeApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let youtubeApiPromise: Promise<YouTubeApi> | null = null;

function loadYouTubeApi(): Promise<YouTubeApi> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (youtubeApiPromise) return youtubeApiPromise;

  youtubeApiPromise = new Promise<YouTubeApi>((resolve, reject) => {
    let settled = false;
    const finish = (api?: YouTubeApi) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      if (api?.Player) {
        resolve(api);
      } else {
        youtubeApiPromise = null;
        reject(new Error("YouTube player did not load"));
      }
    };
    const timeout = window.setTimeout(() => finish(window.YT), 9000);
    window.onYouTubeIframeAPIReady = () => finish(window.YT);
    if (!document.querySelector(`script[src="${YOUTUBE_API_URL}"]`)) {
      const script = document.createElement("script");
      script.src = YOUTUBE_API_URL;
      script.async = true;
      script.onerror = () => finish();
      document.head.appendChild(script);
    }
  });

  return youtubeApiPromise;
}

function videoAllowed(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return !connection?.saveData;
}

// ---------------------------------------------------------------- city bits

function seededRandom(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WINDOW_COLORS = ["#ffd166", "#f9a8d4", "#7dd3fc", "#fca5a5", "#c4b5fd"];

interface CityWindow {
  x: number;
  y: number;
  color: string;
  opacity: number;
}

interface CityBuilding {
  x: number;
  width: number;
  height: number;
  windows: CityWindow[];
  antenna?: number;
  neon?: { x: number; y: number; width: number; color: string };
}

function makeSkyline(seed: number, width: number, base: number, minHeight: number, maxHeight: number): CityBuilding[] {
  const rand = seededRandom(seed);
  const buildings: CityBuilding[] = [];
  let x = -24;
  while (x < width + 24) {
    const bw = 34 + Math.round(rand() * 54);
    const bh = minHeight + Math.round(rand() * (maxHeight - minHeight));
    const windows: CityWindow[] = [];
    const cell = 13;
    const cols = Math.max(1, Math.floor((bw - 10) / cell));
    const rows = Math.max(1, Math.floor((bh - 12) / cell));
    const tint = WINDOW_COLORS[Math.floor(rand() * WINDOW_COLORS.length)];
    for (let c = 0; c < cols; c += 1) {
      for (let r = 0; r < rows; r += 1) {
        if (rand() < 0.55) continue;
        windows.push({
          x: x + 7 + c * cell,
          y: base - bh + 8 + r * cell,
          color: rand() < 0.75 ? tint : WINDOW_COLORS[Math.floor(rand() * WINDOW_COLORS.length)],
          opacity: 0.5 + rand() * 0.45,
        });
      }
    }
    const building: CityBuilding = { x, width: bw, height: bh, windows };
    if (rand() < 0.28) building.antenna = 16 + Math.round(rand() * 26);
    if (rand() < 0.2 && bh > 68) {
      building.neon = {
        x: x + bw * 0.2,
        y: base - bh + 14 + rand() * (bh - 44),
        width: bw * 0.6,
        color: rand() < 0.5 ? "#f472b6" : "#67e8f9",
      };
    }
    buildings.push(building);
    x += bw + Math.round(rand() * 12);
  }
  return buildings;
}

const FAR_BUILDINGS = makeSkyline(11, 1440, 200, 64, 150);
const NEAR_BUILDINGS = makeSkyline(29, 1440, 160, 36, 140);

interface SkyStar {
  x: number;
  y: number;
  size: number;
  opacity: number;
  delay: number;
  duration: number;
  color: string;
}

const SKY_STARS: SkyStar[] = (() => {
  const rand = seededRandom(13);
  const colors = ["#ffffff", "#ffffff", "#ffffff", "#fff4d6", "#dbeafe"];
  return Array.from({ length: 380 }, () => ({
    x: Number((1.5 + rand() * 97).toFixed(2)),
    y: Number((2 + rand() * 46).toFixed(2)),
    size: Number((0.85 + rand() * 1.25).toFixed(2)),
    opacity: Number((0.25 + rand() * 0.55).toFixed(2)),
    delay: Number((rand() * 4).toFixed(2)),
    duration: Number((2.8 + rand() * 3).toFixed(2)),
    color: colors[Math.floor(rand() * colors.length)],
  }));
})();

function Skyline(props: { buildings: CityBuilding[]; base: number; fill: string; windowOpacity: number; className: string }) {
  return (
    <svg
      className={props.className}
      viewBox={`0 0 1440 ${props.base}`}
      preserveAspectRatio="xMidYMax slice"
      aria-hidden="true">
      {props.buildings.map((building, index) => (
        <g key={index}>
          <rect x={building.x} y={props.base - building.height} width={building.width} height={building.height} fill={props.fill} />
          {building.antenna ? (
            <rect
              x={building.x + building.width / 2 - 1}
              y={props.base - building.height - building.antenna}
              width={2}
              height={building.antenna}
              fill={props.fill}
            />
          ) : null}
          {building.windows.map((window, windowIndex) => (
            <rect
              key={windowIndex}
              x={window.x}
              y={window.y}
              width={5}
              height={7}
              fill={window.color}
              opacity={window.opacity * props.windowOpacity}
            />
          ))}
          {building.neon ? (
            <>
              <rect
                x={building.neon.x - 3}
                y={building.neon.y - 3}
                width={building.neon.width + 6}
                height={13}
                rx={4}
                fill={building.neon.color}
                opacity={0.22 * props.windowOpacity}
              />
              <rect x={building.neon.x} y={building.neon.y} width={building.neon.width} height={7} rx={3} fill={building.neon.color} opacity={0.9 * props.windowOpacity} />
            </>
          ) : null}
        </g>
      ))}
    </svg>
  );
}

// -------------------------------------------------------- star constellation

function randomHash(seed: number) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

interface StarPoint {
  x: number;
  y: number;
  size: number;
  delay: number;
  duration: number;
  bright: boolean;
  color: string;
}

interface WrapToken {
  text: string;
  space: boolean;
}

// Words stay whole; breaks are allowed after hyphens. Character splitting is
// only turned on when a title has no clean word wrap left.
function tokenizeTitle(text: string): WrapToken[] {
  const words = text.split(/\s+/).filter(Boolean);
  const tokens: WrapToken[] = [];
  words.forEach((word, wordIndex) => {
    const parts = word.match(/[^-]+-?|-/g) ?? [word];
    parts.forEach((part, partIndex) => {
      tokens.push({ text: part, space: wordIndex > 0 && partIndex === 0 });
    });
  });
  return tokens;
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, allowSplit = true): string[] {
  const tokens = tokenizeTitle(text);
  const lines: string[] = [];
  let current = "";
  const pushCurrent = () => {
    if (current) {
      lines.push(current);
      current = "";
    }
  };
  for (const token of tokens) {
    if (allowSplit && ctx.measureText(token.text).width > maxWidth) {
      pushCurrent();
      let chunk = "";
      for (const char of token.text) {
        const attempt = chunk + char;
        if (chunk && ctx.measureText(attempt).width > maxWidth) {
          lines.push(chunk);
          chunk = char;
        } else {
          chunk = attempt;
        }
      }
      current = chunk;
      continue;
    }
    const attempt = current ? current + (token.space ? " " : "") + token.text : token.text;
    if (!current || ctx.measureText(attempt).width <= maxWidth) {
      current = attempt;
    } else {
      lines.push(current);
      current = token.text;
    }
  }
  if (current) lines.push(current);
  return lines;
}

interface TitleLayout {
  text: string;
  fontSize: number;
  lineHeight: number;
  height: number;
  lines: string[];
}

function getTitleLayout(title: string, maxWidth: number): TitleLayout | null {
  const text = title.toUpperCase().trim();
  if (!text || maxWidth < 40) return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const narrow = maxWidth < 230;
  const maxLines = narrow ? 4 : 2;
  const maxSize = narrow ? 48 : maxWidth < 460 ? 56 : 78;
  const maxHeight = narrow ? 150 : maxWidth < 460 ? 122 : 152;
  const minSize = 11;
  const tokens = tokenizeTitle(text);

  const balance = (size: number, wrapped: string[]): string[] => {
    if (wrapped.length < 2 || tokens.length <= wrapped.length) return wrapped;
    ctx.font = `800 ${size}px "Open Sans", system-ui, sans-serif`;
    const lineHeight = Math.round(size * 1.16);
    const allowed = Math.min(maxLines, Math.floor(maxHeight / lineHeight));
    let best = wrapped;
    let bestScore = -Infinity;
    for (let count = wrapped.length; count <= allowed; count += 1) {
      const target = text.replace(/\s+/g, "").length / count;
      const out: string[] = [];
      let current = "";
      for (const token of tokens) {
        const attempt = current ? current + (token.space ? " " : "") + token.text : token.text;
        const tooWide = ctx.measureText(attempt).width > maxWidth;
        const overTarget = Boolean(current) && current.length >= target && out.length < count - 1;
        if (current && (tooWide || overTarget)) {
          out.push(current);
          current = token.text;
        } else {
          current = attempt;
        }
      }
      if (current) out.push(current);
      if (out.length > maxLines) continue;
      const widths = out.map((line) => ctx.measureText(line).width);
      if (widths.some((width) => width > maxWidth)) continue;
      const score = Math.min(...widths) - (Math.max(...widths) - Math.min(...widths)) * 0.4;
      if (score > bestScore) {
        bestScore = score;
        best = out;
      }
    }
    return best;
  };

  const attempt = (allowSplit: boolean): TitleLayout | null => {
    for (let size = maxSize; size >= minSize; size -= 2) {
      ctx.font = `800 ${size}px "Open Sans", system-ui, sans-serif`;
      const wrapped = wrapLines(ctx, text, maxWidth, allowSplit);
      const lineHeight = Math.round(size * 1.16);
      if (wrapped.length > maxLines || lineHeight * wrapped.length > maxHeight) continue;
      if (wrapped.some((line) => ctx.measureText(line).width > maxWidth)) continue;
      // Avoid leaving a tiny hyphen fragment like "MIS-" on a line of its own
      // when a slightly smaller size can keep the whole word together.
      const strandedFragment = wrapped.some((line) => {
        const trimmed = line.trim();
        return trimmed.length <= 6 && trimmed.endsWith("-");
      });
      if (strandedFragment && size > minSize) continue;
      const balanced = balance(size, wrapped);
      const lines = balanced.length <= maxLines && lineHeight * balanced.length <= maxHeight ? balanced : wrapped;
      return { text, fontSize: size, lineHeight, height: lineHeight * lines.length, lines };
    }
    return null;
  };

  const clean = attempt(false);
  if (clean) return clean;
  const split = attempt(true);
  if (split) return split;

  ctx.font = `800 ${minSize}px "Open Sans", system-ui, sans-serif`;
  const fallback = wrapLines(ctx, text, maxWidth).slice(0, maxLines);
  const lineHeight = Math.round(minSize * 1.16);
  const lines = fallback.length ? fallback : [text];
  return { text, fontSize: minSize, lineHeight, height: lineHeight * lines.length, lines };
}

const starTitleCache = new Map<string, { stars: StarPoint[]; height: number } | null>();

function buildStarTitle(title: string, maxWidth: number): { stars: StarPoint[]; height: number } | null {
  const cacheKey = `${title}:${maxWidth}`;
  if (starTitleCache.has(cacheKey)) return starTitleCache.get(cacheKey) ?? null;
  const built = buildStarTitleUncached(title, maxWidth);
  if (starTitleCache.size >= 12) starTitleCache.clear();
  starTitleCache.set(cacheKey, built);
  return built;
}

function buildStarTitleUncached(title: string, maxWidth: number): { stars: StarPoint[]; height: number } | null {
  const layout = getTitleLayout(title, maxWidth);
  if (!layout) return null;
  const { text, fontSize, lineHeight, height, lines } = layout;
  const narrow = maxWidth < 230;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  const width = Math.max(1, Math.ceil(maxWidth));
  canvas.width = width;
  canvas.height = Math.max(1, height);
  ctx.font = `800 ${fontSize}px "Open Sans", system-ui, sans-serif`;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(1.7, fontSize * 0.048);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((line, index) => {
    ctx.strokeText(line, width / 2, index * lineHeight + lineHeight / 2 + 1);
  });

  const pixels = ctx.getImageData(0, 0, width, height).data;
  const mask: number[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (pixels[(y * width + x) * 4 + 3] > 110) mask.push(y * width + x);
    }
  }
  if (mask.length === 0) return null;

  let state = (text.split("").reduce((sum, char) => sum + char.charCodeAt(0), 0) + fontSize * 17) >>> 0;
  const rand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };

  // Long titles get as many stars as the sky has so every letter stays countable.
  const letterCount = text.replace(/\s+/g, "").length;
  const desired = Math.min(Math.max(narrow ? 200 : 230, letterCount * (narrow ? 8 : 10)), narrow ? 320 : SKY_STARS.length - 8);
  const stroke = Math.max(1.7, fontSize * 0.048);
  let spacing = Math.max(1.2, mask.length / (desired * (stroke + 0.8)));
  let chosen: { x: number; y: number }[] = [];
  for (let pass = 0; pass < 5; pass += 1) {
    chosen = [];
    const grid = new Map<number, number[]>();
    const cell = Math.max(1.5, spacing);
    const minSq = spacing * spacing;
    let attempts = 0;
    while (chosen.length < desired && attempts < desired * 80) {
      attempts += 1;
      const flat = mask[Math.floor(rand() * mask.length)];
      const x = flat % width;
      const y = Math.floor(flat / width);
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      let ok = true;
      for (let oy = -1; oy <= 1 && ok; oy += 1) {
        for (let ox = -1; ox <= 1 && ok; ox += 1) {
          const bucket = grid.get((cy + oy) * 2048 + (cx + ox));
          if (!bucket) continue;
          for (let index = 0; index < bucket.length; index += 2) {
            const dx = bucket[index] - x;
            const dy = bucket[index + 1] - y;
            if (dx * dx + dy * dy < minSq) {
              ok = false;
              break;
            }
          }
        }
      }
      if (!ok) continue;
      chosen.push({ x, y });
      const key = cy * 2048 + cx;
      const bucket = grid.get(key);
      if (bucket) bucket.push(x, y);
      else grid.set(key, [x, y]);
    }
    if (chosen.length >= desired * 0.8 || spacing <= 1.3) break;
    spacing *= 0.78;
  }
  if (chosen.length === 0) return null;

  const baseSize = Math.max(1.35, Math.min(2.75, fontSize * 0.042));
  const starColors = ["#ffffff", "#ffffff", "#fff4d6", "#ffe9b8", "#dbeafe"];
  const stars: StarPoint[] = chosen.map((point) => {
    const a = rand();
    const b = rand();
    const c = rand();
    const bright = c > 0.92;
    return {
      x: point.x,
      y: point.y,
      size: Number((baseSize + a * 0.85 + (bright ? 0.85 : 0)).toFixed(2)),
      delay: Number((b * 2.6).toFixed(2)),
      duration: Number((1.9 + c * 1.6).toFixed(2)),
      bright,
      color: starColors[Math.floor(a * starColors.length)],
    };
  });
  return { stars, height };
}

type TitlePhase = "hidden" | "forming" | "returning";

interface StarAssignment {
  dx: number;
  dy: number;
  size: number;
  color: string;
  bright: boolean;
  duration: number;
  delay: number;
}

const STAR_EASE_STEPS = 48;
const STAR_EASE_TABLE = (() => {
  const curve = (t: number, p1: number, p2: number) => {
    const mt = 1 - t;
    return 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t;
  };
  const sample = (x: number) => {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 20; i += 1) {
      const mid = (lo + hi) / 2;
      if (curve(mid, 0.35, 0.25) < x) lo = mid;
      else hi = mid;
    }
    return curve((lo + hi) / 2, 0.02, 1);
  };
  const table = new Float32Array(STAR_EASE_STEPS + 1);
  for (let i = 0; i <= STAR_EASE_STEPS; i += 1) table[i] = sample(i / STAR_EASE_STEPS);
  return table;
})();

function starEase(p: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const f = p * STAR_EASE_STEPS;
  const i = Math.floor(f);
  return STAR_EASE_TABLE[i] + (STAR_EASE_TABLE[i + 1] - STAR_EASE_TABLE[i]) * (f - i);
}

interface PreparedStarTitle {
  key: string;
  title: string;
  assignments: (StarAssignment | null)[];
  settleMs: number;
}

const SkyStars = memo(function SkyStars({ sceneRef, title, phase, onFormed }: {
  sceneRef: RefObject<HTMLDivElement>;
  title: string | null;
  phase: TitlePhase;
  onFormed?: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef<TitlePhase>(phase);
  phaseRef.current = phase;
  const titleRef = useRef<string | null>(title);
  titleRef.current = title;
  const preparedRef = useRef<PreparedStarTitle | null>(null);
  const [armed, setArmed] = useState<{ title: string; settleMs: number } | null>(null);

  useEffect(() => {
    if (!title) {
      preparedRef.current = null;
      setArmed(null);
      return undefined;
    }
    if (phase === "returning") return undefined;
    const scene = sceneRef.current;
    if (!scene) return undefined;
    let alive = true;

    const build = (force = false) => {
      const sceneWidth = scene.clientWidth;
      const sceneHeight = scene.clientHeight;
      if (sceneWidth < 80 || sceneHeight < 80) return;
      const key = `${sceneWidth}x${sceneHeight}:${title}`;
      if (!force && preparedRef.current?.key === key) return;
      const styles = window.getComputedStyle(scene);
      const resolve = (raw: string, fallback: number, base: number) => {
        const value = parseFloat(raw);
        if (!Number.isFinite(value)) return fallback;
        return raw.trim().endsWith("%") ? (value / 100) * base : value;
      };
      const bbWidth = resolve(styles.getPropertyValue("--bb-w"), 170, sceneWidth);
      const bbLeft = resolve(styles.getPropertyValue("--bb-left"), 10, sceneWidth);
      const boxLeft = bbLeft + bbWidth + 12;
      const boxWidth = Math.max(60, Math.floor(sceneWidth - boxLeft - sceneWidth * 0.03));

      const built = buildStarTitle(title, boxWidth);
      if (!built) {
        preparedRef.current = null;
        if (alive) setArmed(null);
        return;
      }
      const boxTop = sceneHeight * 0.41 - built.height / 2;
      const order = SKY_STARS.map((star, index) => ({
        index,
        visible: (star.x / 100) * sceneWidth > bbLeft + bbWidth ? 1 : 0,
        shuffle: randomHash(index * 7.3 + title.length * 3.1),
      })).sort((a, b) => b.visible - a.visible || a.shuffle - b.shuffle);

      const next: (StarAssignment | null)[] = SKY_STARS.map(() => null);
      const count = Math.min(built.stars.length, order.length);
      for (let i = 0; i < count; i += 1) {
        const target = built.stars[i];
        const starIndex = order[i].index;
        const home = SKY_STARS[starIndex];
        const dx = boxLeft + target.x - (home.x / 100) * sceneWidth;
        const dy = boxTop + target.y - (home.y / 100) * sceneHeight;
        const distance = Math.hypot(dx, dy);
        next[starIndex] = {
          dx,
          dy,
          size: target.size,
          color: target.color,
          bright: target.bright,
          duration: Math.round(1300 + Math.min(700, distance * 0.5)),
          delay: Math.round(randomHash(starIndex + 3) * 280 + Math.min(120, distance * 0.1)),
        };
      }
      let settleMs = 0;
      for (const spot of next) {
        if (spot) settleMs = Math.max(settleMs, spot.delay + spot.duration);
      }
      const result: PreparedStarTitle = { key, title, assignments: next, settleMs };
      preparedRef.current = result;
      if (alive) setArmed({ title, settleMs });
    };

    // Build the constellation during the hidden black beat so the forming
    // frame only flips the phase and starts the canvas motion.
    build();
    const onResize = () => build(true);
    window.addEventListener("resize", onResize);
    const fontsPending = typeof document !== "undefined" && document.fonts ? document.fonts.status !== "loaded" : false;
    if (fontsPending && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!alive) return;
        starTitleCache.clear();
        build(true);
      });
    }
    return () => {
      alive = false;
      window.removeEventListener("resize", onResize);
    };
  }, [phase, sceneRef, title]);

  useEffect(() => {
    if (phase !== "forming" || !armed || armed.title !== title) return undefined;
    const formedTimer = window.setTimeout(() => onFormed?.(), armed.settleMs + 90);
    return () => window.clearTimeout(formedTimer);
  }, [armed, onFormed, phase, title]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const count = SKY_STARS.length;
    const lastX = new Float32Array(count);
    const lastY = new Float32Array(count);
    const fromX = new Float32Array(count);
    const fromY = new Float32Array(count);
    const returnDur = new Float32Array(count);
    const returnDel = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      const hash = randomHash(i * 1.37 + 5);
      returnDur[i] = Math.round(1450 + hash * 350);
      returnDel[i] = Math.round(hash * 140);
    }
    const xs = new Float32Array(count);
    const ys = new Float32Array(count);
    const radii = new Float32Array(count);
    const alphas = new Float32Array(count);
    const haloRadii = new Float32Array(count);
    const haloAlphas = new Float32Array(count);
    const colors: string[] = new Array(count);
    const glowSprite = document.createElement("canvas");
    glowSprite.width = 64;
    glowSprite.height = 64;
    const glowCtx = glowSprite.getContext("2d");
    const glowReady = Boolean(glowCtx);
    if (glowCtx) {
      const glowGradient = glowCtx.createRadialGradient(32, 32, 0, 32, 32, 32);
      glowGradient.addColorStop(0, "rgba(255,246,222,0.95)");
      glowGradient.addColorStop(0.32, "rgba(255,246,222,0.38)");
      glowGradient.addColorStop(1, "rgba(255,246,222,0)");
      glowCtx.fillStyle = glowGradient;
      glowCtx.fillRect(0, 0, 64, 64);
    }
    const TAU = Math.PI * 2;
    let cssW = 0;
    let cssH = 0;
    let initialised = false;
    let activePhase: TitlePhase = phaseRef.current;
    let phaseStart = performance.now();
    let frame = 0;

    const ensureSize = () => {
      const scene = sceneRef.current;
      if (!scene) return false;
      const width = scene.clientWidth;
      const height = scene.clientHeight;
      if (width < 2 || height < 2) return false;
      if (width !== cssW || height !== cssH) {
        if (initialised && cssW > 0 && cssH > 0) {
          for (let i = 0; i < count; i += 1) {
            lastX[i] = (lastX[i] / cssW) * width;
            lastY[i] = (lastY[i] / cssH) * height;
          }
        }
        cssW = width;
        cssH = height;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      return true;
    };

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (!ensureSize()) return;
      if (!initialised) {
        for (let i = 0; i < count; i += 1) {
          lastX[i] = (SKY_STARS[i].x / 100) * cssW;
          lastY[i] = (SKY_STARS[i].y / 100) * cssH;
        }
        initialised = true;
      }
      const currentPhase = phaseRef.current;
      if (currentPhase !== activePhase) {
        if (currentPhase === "returning") {
          fromX.set(lastX);
          fromY.set(lastY);
        }
        activePhase = currentPhase;
        phaseStart = now;
      }
      ctx.clearRect(0, 0, cssW, cssH);
      const prepared = preparedRef.current;
      const titleMatch = Boolean(prepared && prepared.title === titleRef.current);
      const elapsed = now - phaseStart;
      const timeSec = now / 1000;

      for (let i = 0; i < count; i += 1) {
        const star = SKY_STARS[i];
        const homeX = (star.x / 100) * cssW;
        const homeY = (star.y / 100) * cssH;
        let x = homeX;
        let y = homeY;
        let size = star.size;
        let color = star.color;
        let bright = false;
        let glow = false;
        if (activePhase === "forming" && titleMatch && prepared) {
          const assignment = prepared.assignments[i];
          if (assignment) {
            glow = true;
            bright = assignment.bright;
            size = assignment.size;
            color = assignment.color;
            let p = 0;
            if (reducedMotion) p = 1;
            else if (elapsed > assignment.delay) p = Math.min(1, (elapsed - assignment.delay) / assignment.duration);
            const eased = starEase(p);
            x = homeX + assignment.dx * eased;
            y = homeY + assignment.dy * eased;
          }
        } else if (activePhase === "returning") {
          let p = 0;
          if (reducedMotion) p = 1;
          else if (elapsed > returnDel[i]) p = Math.min(1, (elapsed - returnDel[i]) / returnDur[i]);
          const eased = starEase(p);
          x = fromX[i] + (homeX - fromX[i]) * eased;
          y = fromY[i] + (homeY - fromY[i]) * eased;
        }
        lastX[i] = x;
        lastY[i] = y;
        let twinkle = 0;
        if (!reducedMotion) {
          const t = timeSec - star.delay;
          if (t > 0) {
            const p = (t / star.duration) % 1;
            twinkle = 0.5 - 0.5 * Math.cos(p * TAU);
          }
        }
        const alpha = star.opacity * (1 - 0.7 * twinkle);
        const radius = Math.max(0.45, (size * 0.5) * (1 - 0.18 * twinkle));
        xs[i] = x;
        ys[i] = y;
        radii[i] = radius;
        alphas[i] = alpha;
        colors[i] = color;
        if (glow) {
          haloRadii[i] = radius * (bright ? 3.4 : 2.4);
          haloAlphas[i] = alpha * (bright ? 0.7 : 0.45);
        } else {
          haloRadii[i] = 0;
          haloAlphas[i] = 0;
        }
      }

      if (glowReady) {
        for (let i = 0; i < count; i += 1) {
          const hr = haloRadii[i];
          if (hr <= 0) continue;
          ctx.globalAlpha = haloAlphas[i];
          ctx.drawImage(glowSprite, xs[i] - hr, ys[i] - hr, hr * 2, hr * 2);
        }
      } else {
        for (let i = 0; i < count; i += 1) {
          const hr = haloRadii[i];
          if (hr <= 0) continue;
          ctx.globalAlpha = haloAlphas[i];
          ctx.fillStyle = colors[i];
          ctx.beginPath();
          ctx.arc(xs[i], ys[i], hr, 0, TAU);
          ctx.fill();
        }
      }
      for (let i = 0; i < count; i += 1) {
        ctx.globalAlpha = alphas[i];
        ctx.fillStyle = colors[i];
        ctx.beginPath();
        ctx.arc(xs[i], ys[i], radii[i], 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [sceneRef]);

  return (
    <canvas
      ref={canvasRef}
      className="sky-stars absolute inset-0 z-[3]"
      style={{ width: "100%", height: "100%" }}
      aria-hidden="true"
    />
  );
});

const TOWER_WINDOW_COLORS = ["#ffd166", "#f9a8d4", "#7dd3fc", "#fca5a5", "#c4b5fd"];
const TOWER_WINDOWS = Array.from({ length: 220 }, (_, index) => {
  const lit = randomHash(index * 1.7 + 11) > 0.44;
  const color = TOWER_WINDOW_COLORS[Math.floor(randomHash(index * 2.3 + 5) * TOWER_WINDOW_COLORS.length)];
  return {
    lit,
    color,
    opacity: Number((0.35 + randomHash(index + 7) * 0.55).toFixed(2)),
  };
});

// ------------------------------------------------------------- the billboard

function TrailerScreen({ trailer, playerRef, hostRef, playing, visible, fadeInMs, engage, release }: {
  trailer: TrendingTrailer;
  playerRef: RefObject<YouTubePlayer>;
  hostRef: RefObject<HTMLDivElement>;
  playing: boolean;
  visible: boolean;
  fadeInMs: number;
  engage: () => void;
  release: () => void;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLDivElement>(null);
  const last = useRef(-Infinity);
  const sound = useRef(false);
  const muteTimer = useRef<number | null>(null);
  const [audible, setAudible] = useState(false);
  const [wide, setWide] = useState(false);
  const [active, setActive] = useState(false);
  const player = () => playerRef.current as (YouTubePlayer & { unMute?: () => void }) | null;

  useEffect(() => {
    const sync = () => {
      const full = document.fullscreenElement === frame.current;
      setWide(full);
      if (!full && !sound.current) release();
    };
    document.addEventListener('fullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      if (muteTimer.current) {
        window.clearTimeout(muteTimer.current);
        muteTimer.current = null;
      }
    };
  }, [release]);

  useEffect(() => {
    if (!wide) return undefined;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWide(false);
        if (!sound.current) release();
      }
    };
    window.addEventListener('keydown', escape);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener('keydown', escape);
      if (document.fullscreenElement === frame.current) void document.exitFullscreen();
    };
  }, [wide, release]);

  function expand() {
    if (wide) {
      if (document.fullscreenElement) void document.exitFullscreen();
      setWide(false);
      if (!sound.current) release();
      return;
    }
    engage();
    setActive(true);
    player()?.playVideo?.();
    setWide(true);
    frame.current?.requestFullscreen?.().catch(() => { /* use viewport layout */ });
  }

  function tap() {
    const now = performance.now();
    const twice = now - last.current < 380;
    last.current = twice ? -Infinity : now;
    const video = player();
    setActive(true);
    if (twice) {
      if (muteTimer.current) {
        window.clearTimeout(muteTimer.current);
        muteTimer.current = null;
      }
      if (!sound.current) {
        sound.current = true;
        setAudible(true);
        video?.unMute?.();
        engage();
      }
      expand();
      return;
    }
    if (!sound.current) {
      sound.current = true;
      setAudible(true);
      engage();
      video?.unMute?.();
      video?.playVideo?.();
      return;
    }
    // Muting again lets the show carry on to the next title once this trailer
    // is done, after a short pause so a double tap still opens fullscreen.
    sound.current = false;
    setAudible(false);
    video?.mute?.();
    if (muteTimer.current) window.clearTimeout(muteTimer.current);
    muteTimer.current = window.setTimeout(() => {
      muteTimer.current = null;
      release();
    }, 380);
  }

  return (
    <div style={{border:'3px solid #625676',borderRadius:5,padding:4,background:'#110d20',boxShadow:'inset 0 1px #eee4ff, 4px 5px 0 #23182e,0 8px 30px #a43c9366'}} className="relative w-full">
      <div className="relative aspect-video w-full">
        <div ref={frame} className="pointer-events-auto flex items-center justify-center bg-black" style={{position:wide?'fixed':'absolute',inset:0,zIndex:wide?9999:1,touchAction:'manipulation'}}>
          <div className="billboard-screen pointer-events-none relative aspect-video overflow-hidden" style={{width:wide?'min(100vw, 177.77dvh)':'100%'}}>
            {trailer.backdrop && <div className="absolute inset-0 bg-cover bg-center" style={{backgroundImage:`url(${trailer.backdrop})`}} />}
            <div ref={hostRef} className="billboard-player-host absolute inset-0 transition-opacity duration-500" style={{opacity:playing?1:0}} />
            <div className="pointer-events-none absolute inset-0 bg-black" style={{opacity:visible?0:1,transition:`opacity ${visible?fadeInMs:FADE_OUT_MS}ms ease-in-out`}} aria-hidden="true" />
          </div>
          <button type="button" onClick={tap} disabled={!visible} className="absolute inset-0 h-full w-full select-none" style={{touchAction:'manipulation'}} aria-label={`${audible?'Mute':'Unmute'} trailer: ${trailer.title}`} title={audible ? "Tap to mute and continue · Double-tap for fullscreen" : "Tap for sound · Double-tap for fullscreen"}>
            <span className="absolute bottom-2 left-2 rounded-full bg-black/70 px-2 py-1 text-xs text-white">{!playing?'Play':audible?'Mute':'Unmute'}</span>
          </button>
          <button type="button" onClick={expand} className="absolute right-1 top-1 rounded-full bg-black/70 px-3 py-2 text-white" aria-label={wide?'Exit fullscreen':'Fullscreen'}>{wide?'×':'⛶'}</button>
        </div>
      </div>
      {active && !wide && <Link className="pointer-events-auto absolute left-0 top-full z-10 mt-4 w-full rounded bg-black/80 p-1 text-center text-xs font-bold text-white" aria-label={t('home.hero.trendingNow',{title:trailer.title})} to={`/title/${encodeURIComponent(mediaItemToId(trailer.media))}`}>{trailer.title}</Link>}
    </div>
  );
}

function StarTitleName({ title, to, phase, formed }: { title: string; to: string; phase: TitlePhase; formed: boolean }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLAnchorElement>(null);
  const [layout, setLayout] = useState<TitleLayout | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const update = () => {
      const width = Math.floor(node.clientWidth);
      if (!width) return;
      setLayout(getTitleLayout(title, width));
    };
    update();
    void document.fonts.ready.then(() => {
      if (node.isConnected) update();
    });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [title]);

  useEffect(() => {
    if (phase !== "forming") return;
    const node = ref.current;
    if (!node) return;
    node.getAnimations().forEach((animation) => animation.cancel());
    node.style.opacity = "0";
    if (!formed) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      node.style.opacity = "0.95";
      return;
    }
    // The readable name only appears after the last star has landed, settling
    // in over the finished constellation instead of flashing ahead of it.
    node.animate(
      [
        { opacity: 0, transform: "translateY(-50%) scale(0.96)" },
        { opacity: 0.95, transform: "translateY(-50%) scale(1)" },
      ],
      { duration: 700, fill: "forwards", easing: "ease-out" },
    );
  }, [formed, phase, title]);

  useEffect(() => {
    if (phase !== "returning") return;
    const node = ref.current;
    if (!node) return;
    const computed = Number.parseFloat(window.getComputedStyle(node).opacity);
    const from = Number.isFinite(computed) ? computed : 0.95;
    node.getAnimations().forEach((animation) => animation.cancel());
    node.style.opacity = "0";
    if (!(from > 0.01)) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // The word lets go as soon as the stars set off, so it leaves with them
    // instead of hanging in place while they travel home.
    node.animate(
      [
        { opacity: from, transform: "translateY(-50%) scale(1)" },
        { opacity: 0, transform: "translateY(-50%) scale(1.02)" },
      ],
      { duration: Math.round(TITLE_DISPERSE_MS * 0.3), fill: "both", easing: "ease-out" },
    );
  }, [phase]);

  const step = layout ? Math.max(2, Math.min(5, layout.fontSize / 12)) : 3;
  return (
    <Link
      ref={ref}
      to={to}
      aria-label={t("home.hero.trendingNow", { title })}
      className="sky-name tabbable absolute z-[3] text-center font-extrabold uppercase"
      style={{
        left: "calc(var(--bb-left) + var(--bb-w) + 12px)",
        right: "3%",
        top: "41%",
        transform: "translateY(-50%)",
        height: layout ? `${layout.height}px` : undefined,
        fontSize: layout ? `${layout.fontSize}px` : undefined,
        lineHeight: layout ? `${layout.lineHeight}px` : 1.16,
        whiteSpace: "pre-line",
        backgroundImage:
          "radial-gradient(circle, #fff 0%, #fff3ca 36%, transparent 56%), radial-gradient(circle, #d4edff 0%, transparent 42%)",
        backgroundSize: `${step}px ${step}px, ${step * 2.5}px ${step * 2.5}px`,
        backgroundClip: "text",
        WebkitBackgroundClip: "text",
        WebkitTextFillColor: "transparent",
        color: "transparent",
        filter: "drop-shadow(0 0 7px #fff)",
        opacity: 0,
        pointerEvents: phase === "forming" && formed ? "auto" : "none",
      }}>
      {layout ? layout.lines.join("\n") : title}
    </Link>
  );
}

export function HeroCityBillboard() {
  const sceneRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YouTubePlayer | null>(null);
  const mountedRef = useRef(true);
  const visibleRef = useRef(true);
  const seenRef = useRef<Set<string>>(new Set());
  const pendingRef = useRef<TrendingTrailer | null>(null);
  const fetchingRef = useRef<Promise<TrendingTrailer | null> | null>(null);
  const shownKeyRef = useRef("");
  const switchingRef = useRef(false);
  const retryRef = useRef<number | null>(null);
  const fadeInTimerRef = useRef<number | null>(null);
  const preloadRef = useRef<HTMLImageElement | null>(null);

  const [trailer, setTrailer] = useState<TrendingTrailer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [screenVisible, setScreenVisible] = useState(false);
  const [titlePhase, setTitlePhase] = useState<TitlePhase>("hidden");
  const [titleFormed, setTitleFormed] = useState(false);
  const markTitleFormed = useCallback(() => setTitleFormed(true), []);
  const titleStartedRef = useRef(false);
  const [selected, setSelected] = useState(false);
  const selectedRef = useRef(false);
  selectedRef.current = selected;
  const releaseTimerRef = useRef<number | null>(null);
  const lastReleaseRef = useRef(0);

  const beginTitle = useCallback(() => {
    if (titleStartedRef.current) return;
    titleStartedRef.current = true;
    if (fadeInTimerRef.current) {
      window.clearTimeout(fadeInTimerRef.current);
      fadeInTimerRef.current = null;
    }
    if (!mountedRef.current) return;
    setScreenVisible(true);
    setTitlePhase("forming");
  }, []);

  useEffect(() => {
    if (!trailer || !playing || titlePhase !== "hidden") return undefined;
    const timer = window.setTimeout(() => beginTitle(), PLAYER_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [beginTitle, playing, titlePhase, trailer]);

  useEffect(() => {
    if (titlePhase !== "forming") setTitleFormed(false);
  }, [titlePhase]);

  const preloadBackdrop = useCallback((url?: string) => {
    if (!url) return;
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    preloadRef.current = img;
    if (typeof img.decode === "function") void img.decode().catch(() => undefined);
  }, []);

  const fetchNext = useCallback((): Promise<TrendingTrailer | null> => {
    if (fetchingRef.current) return fetchingRef.current;
    const run = (async () => {
      if (seenRef.current.size >= SEEN_LIMIT) seenRef.current.clear();
      const next = await loadTrendingTrailer(seenRef.current);
      if (next) seenRef.current.add(`${next.media.type}:${next.media.id}`);
      return next;
    })().finally(() => {
      fetchingRef.current = null;
    });
    fetchingRef.current = run;
    return run;
  }, []);

  // Grab the following trailer a few seconds early so the swap itself is
  // just the on-screen transition, with no waiting on the network.
  const prefetchNext = useCallback(async (): Promise<void> => {
    if (!mountedRef.current || pendingRef.current || switchingRef.current) return;
    try {
      const next = await fetchNext();
      if (!mountedRef.current || !next) return;
      const key = `${next.media.type}:${next.media.id}`;
      if (!pendingRef.current && shownKeyRef.current !== key) {
        pendingRef.current = next;
        preloadBackdrop(next.backdrop);
      }
    } catch {
      // the rotation will try again
    }
  }, [fetchNext, preloadBackdrop]);

  const advance = useCallback(async (): Promise<void> => {
    if (releaseTimerRef.current) {
      window.clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
    if (!mountedRef.current || switchingRef.current) return;
    switchingRef.current = true;
    try {
      let next = pendingRef.current;
      pendingRef.current = null;
      if (!next) next = await fetchNext();
      if (!mountedRef.current) return;
      if (!next) {
        if (retryRef.current) window.clearTimeout(retryRef.current);
        retryRef.current = window.setTimeout(() => {
          retryRef.current = null;
          void advance();
        }, NEXT_RETRY_MS);
        return;
      }
      preloadBackdrop(next.backdrop);
      shownKeyRef.current = `${next.media.type}:${next.media.id}`;
      setPlaying(false);
      titleStartedRef.current = false;
      setTitlePhase("hidden");
      setScreenVisible(false);
      setTrailer(next);
      if (fadeInTimerRef.current) window.clearTimeout(fadeInTimerRef.current);
      fadeInTimerRef.current = window.setTimeout(() => {
        fadeInTimerRef.current = null;
        beginTitle();
      }, TITLE_START_TIMEOUT_MS);
    } catch {
      // offline: try again on the next rotation
    } finally {
      switchingRef.current = false;
    }
  }, [beginTitle, fetchNext, preloadBackdrop]);

  // Once the visitor is done with the trailer they chose to hear (muted it
  // again, finished it, or left fullscreen), let the stars go home, hold the
  // billboard black for a beat and bring the next title in.
  const release = useCallback(() => {
    if (!selectedRef.current) return;
    selectedRef.current = false;
    lastReleaseRef.current = performance.now();
    setSelected(false);
    setTitlePhase("returning");
    setScreenVisible(false);
    if (releaseTimerRef.current) window.clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = window.setTimeout(() => {
      releaseTimerRef.current = null;
      void advance();
    }, TITLE_DISPERSE_MS + BOARD_BLACK_MS);
  }, [advance]);

  useEffect(() => {
    mountedRef.current = true;
    const warmTimer = videoAllowed()
      ? window.setTimeout(() => void loadYouTubeApi().catch(() => undefined), 1200)
      : null;
    const startTimer = window.setTimeout(() => void advance(), START_DELAY_MS);
    return () => {
      mountedRef.current = false;
      window.clearTimeout(startTimer);
      if (warmTimer) window.clearTimeout(warmTimer);
      if (retryRef.current) {
        window.clearTimeout(retryRef.current);
        retryRef.current = null;
      }
      if (fadeInTimerRef.current) {
        window.clearTimeout(fadeInTimerRef.current);
        fadeInTimerRef.current = null;
      }
      if (releaseTimerRef.current) {
        window.clearTimeout(releaseTimerRef.current);
        releaseTimerRef.current = null;
      }
    };
  }, [advance]);

  // Pause the billboard video while the city is scrolled away or the app is
  // in the background; any tap or key press lets a blocked autoplay start.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return undefined;

    const applyPlayback = () => {
      const player = playerRef.current;
      if (!player || typeof player.pauseVideo !== "function") return;
      if (visibleRef.current && !document.hidden) {
        player.playVideo();
      } else {
        player.pauseVideo();
      }
    };

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          visibleRef.current = entries.some((entry) => entry.isIntersecting);
          applyPlayback();
        },
        { threshold: 0.05 },
      );
      observer.observe(scene);
    }
    const onVisibility = () => applyPlayback();
    document.addEventListener("visibilitychange", onVisibility);
    const onGesture = () => applyPlayback();
    window.addEventListener("pointerdown", onGesture, { passive: true });
    window.addEventListener("keydown", onGesture);

    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", onGesture);
      window.removeEventListener("keydown", onGesture);
    };
  }, []);

  useEffect(() => {
    if (!selected) return undefined;
    const stop = window.setInterval(() => {
      if (playerRef.current?.getPlayerState?.() === 0) release();
    }, 500);
    const timeout = window.setTimeout(() => {
      if (playerRef.current?.getPlayerState?.() !== 1) release();
    }, 15000);
    return () => {
      window.clearInterval(stop);
      window.clearTimeout(timeout);
    };
  }, [selected, release]);

  // Keep the same player mounted when the visitor starts a trailer.
  useEffect(() => {
    if (!trailer) return undefined;
    let cancelled = false;
    let showTimer: number | null = null;
    const nudgeTimers: number[] = [];
    const nameLength = trailer.title.replace(/\s+/g, "").length;
    const extraHold = Math.min(3500, Math.max(0, (nameLength - 28) * 140));
    const titleTimer = window.setTimeout(() => {
      if (!cancelled && !selectedRef.current) {
        setTitlePhase("returning");
        setScreenVisible(false);
      }
    }, TITLE_FORM_MS + TITLE_HOLD_MS + extraHold);
    const prefetchTimer = window.setTimeout(() => {
      if (!cancelled) void prefetchNext();
    }, ROTATE_MS + extraHold - PREFETCH_LEAD_MS);
    const rotateTimer = window.setTimeout(() => {
      if (!cancelled && !selectedRef.current && performance.now() - lastReleaseRef.current > TITLE_DISPERSE_MS + BOARD_BLACK_MS) {
        void advance();
      }
    }, ROTATE_MS + extraHold);

    const startPlayer = async () => {
      try {
        const api = await loadYouTubeApi();
        if (cancelled) return;
        const host = hostRef.current;
        if (!host) return;
        host.innerHTML = "";
        const mount = document.createElement("div");
        host.appendChild(mount);
        const key = trailer.youtubeKey;
        const playerVars: Record<string, string | number> = {
          autoplay: 0, controls: 0, disablekb: 1, enablejsapi: 1, fs: 0,
          playsinline: 1, rel: 0, origin: window.location.origin,
        };
        const player = new api.Player(mount, {
          width: "100%",
          height: "100%",
          videoId: key,
          playerVars,
          events: {
            onReady: ({ target }) => {
              if (cancelled) return;
              const iframe = target.getIframe?.();
              if (iframe) {
                iframe.tabIndex = -1;
                iframe.setAttribute('allow', 'autoplay; encrypted-media; fullscreen');
              }
              if (!selectedRef.current) target.mute();
              else (target as YouTubePlayer & { unMute?: () => void }).unMute?.();
              if (visibleRef.current && !document.hidden) target.playVideo();
            },
            onStateChange: (event) => {
              if (cancelled) return;
              if (event.data === 1) {
                if (showTimer) window.clearTimeout(showTimer);
                showTimer = window.setTimeout(() => {
                  if (!cancelled) setPlaying(true);
                }, VIDEO_SHOW_DELAY_MS);
              } else if (event.data === 2) {
                setPlaying(false);
              }
            },
            onError: () => {
              if (!cancelled) setPlaying(false);
            },
          },
        });
        playerRef.current = player;
      } catch {
        // YouTube blocked or offline: the poster stays on the screen.
      }
    };

    const startDelay = window.setTimeout(() => void startPlayer(), PLAYER_START_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(startDelay);
      if (showTimer) window.clearTimeout(showTimer);
      if (rotateTimer) window.clearTimeout(rotateTimer);
      if (prefetchTimer) window.clearTimeout(prefetchTimer);
      if (titleTimer) window.clearTimeout(titleTimer);
      nudgeTimers.forEach((timer) => window.clearTimeout(timer));
      const player = playerRef.current;
      playerRef.current = null;
      if (player) {
        try {
          player.destroy();
        } catch {
          // already gone
        }
      }
      const host = hostRef.current;
      if (host) host.innerHTML = "";
    };
  }, [trailer, advance, prefetchNext]);

  return (
    <div ref={sceneRef} className="hero-city pointer-events-none relative h-[340px] w-full overflow-hidden sm:h-[420px]">
      <div className="hero-city-sky absolute inset-0" aria-hidden="true" />
      <div className="hero-city-horizon absolute inset-0" aria-hidden="true" />
      <div className="hero-city-moon absolute right-[6%] top-6 h-11 w-11 rounded-full sm:right-[6%] sm:top-8 sm:h-16 sm:w-16" aria-hidden="true" />

      <Skyline buildings={FAR_BUILDINGS} base={200} fill="#2a1a45" windowOpacity={0.55} className="absolute inset-x-0 bottom-0 h-[62%] w-full" />

      <SkyStars sceneRef={sceneRef} title={trailer?.title ?? null} phase={titlePhase} onFormed={markTitleFormed} />
      {trailer && (
        <StarTitleName
          key={trailer.youtubeKey}
          title={trailer.title}
          to={`/title/${encodeURIComponent(mediaItemToId(trailer.media))}`}
          phase={titlePhase}
          formed={titleFormed}
        />
      )}

      <div className="billboard-column">
        {trailer ? (
          <TrailerScreen key={trailer.youtubeKey} trailer={trailer} playerRef={playerRef} hostRef={hostRef} playing={playing} visible={screenVisible} fadeInMs={FADE_IN_MS} engage={() => { selectedRef.current = true; setSelected(true); }} release={release} />
        ) : (
          <div className="w-full rounded-[16px] border-2 border-[#4b357a] bg-[#0e0a1c] p-1.5 shadow-[0_0_46px_rgba(236,72,153,0.3)]">
            <div className="billboard-screen relative aspect-video w-full overflow-hidden rounded-[11px] bg-black" />
          </div>
        )}
        <div className="billboard-legs" aria-hidden="true" />
        <div className="billboard-tower" aria-hidden="true">
          <span className="billboard-tower-roof" />
          <div className="billboard-tower-windows">
            {TOWER_WINDOWS.map((window, index) =>
              window.lit ? (
                <span key={index} style={{ background: window.color, opacity: window.opacity }} />
              ) : (
                <span key={index} />
              ),
            )}
          </div>
          <span className="billboard-tower-fade" />
        </div>
      </div>

      <Skyline
        buildings={NEAR_BUILDINGS}
        base={160}
        fill="#0b0714"
        windowOpacity={1}
        className="hero-city-near absolute inset-x-0 bottom-0 z-[2] h-[38%] w-full"
      />
    </div>
  );
}
