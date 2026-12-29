import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { mediaItemToId } from "@/backend/metadata/tmdb";
import { loadTrendingTrailer, TrendingTrailer } from "@/backend/metadata/trailers";

// Roku City-style skyline under the hero. The city lights up with stars, a
// moon and rows of buildings, and the big billboard cycles through trending
// trailers on its own: the title's still until its muted trailer starts, then
// the video, with the title on a glowing marquee under the screen.

const START_DELAY_MS = 700;
const ROTATE_MS = 18000;
const PREFETCH_LEAD_MS = 4000;
const NEXT_RETRY_MS = 6000;
const VIDEO_SHOW_DELAY_MS = 250;
const PLAYER_START_DELAY_MS = 100;
const FADE_OUT_MS = 180;
const FADE_IN_DELAY_MS = 30;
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

const STARS = (() => {
  const rand = seededRandom(7);
  return Array.from({ length: 44 }, () => ({
    x: rand() * 100,
    y: rand() * 55,
    size: 1 + rand() * 1.7,
    opacity: 0.3 + rand() * 0.55,
    delay: rand() * 4,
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

// ------------------------------------------------------------- the billboard

export function HeroCityBillboard() {
  const { t } = useTranslation();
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
  const hasTrailerRef = useRef(false);
  const fadeInTimerRef = useRef<number | null>(null);
  const preloadRef = useRef<HTMLImageElement | null>(null);

  const [trailer, setTrailer] = useState<TrendingTrailer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [screenVisible, setScreenVisible] = useState(false);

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
      if (hasTrailerRef.current) {
        setScreenVisible(false);
        await new Promise((resolve) => window.setTimeout(resolve, FADE_OUT_MS));
        if (!mountedRef.current) return;
      }
      hasTrailerRef.current = true;
      shownKeyRef.current = `${next.media.type}:${next.media.id}`;
      setPlaying(false);
      setTrailer(next);
      if (fadeInTimerRef.current) window.clearTimeout(fadeInTimerRef.current);
      fadeInTimerRef.current = window.setTimeout(() => {
        fadeInTimerRef.current = null;
        if (mountedRef.current) setScreenVisible(true);
      }, FADE_IN_DELAY_MS);
    } catch {
      // offline: try again on the next rotation
    } finally {
      switchingRef.current = false;
    }
  }, [fetchNext, preloadBackdrop]);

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
        player.mute();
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

  // One player per trailer; the next title goes up on the billboard every 30s.
  useEffect(() => {
    if (!trailer) return undefined;
    let cancelled = false;
    let showTimer: number | null = null;
    let rotateTimer: number | null = null;
    let prefetchTimer: number | null = null;
    const nudgeTimers: number[] = [];

    prefetchTimer = window.setTimeout(() => {
      if (!cancelled) void prefetchNext();
    }, ROTATE_MS - PREFETCH_LEAD_MS);

    rotateTimer = window.setTimeout(() => {
      if (!cancelled) void advance();
    }, ROTATE_MS);

    const startPlayer = async () => {
      if (!videoAllowed()) return;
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
          autoplay: 1,
          mute: 1,
          controls: 0,
          disablekb: 1,
          enablejsapi: 1,
          fs: 0,
          iv_load_policy: 3,
          loop: 1,
          modestbranding: 1,
          playsinline: 1,
          rel: 0,
          playlist: key,
        };
        if (window.location.origin.startsWith("http")) playerVars.origin = window.location.origin;

        const player = new api.Player(mount, {
          width: "100%",
          height: "100%",
          videoId: key,
          playerVars,
          events: {
            onReady: (event) => {
              const ready = event.target;
              ready.mute();
              try {
                const iframe = typeof ready.getIframe === "function" ? ready.getIframe() : null;
                if (iframe) iframe.setAttribute("allow", "autoplay; encrypted-media; picture-in-picture");
              } catch {
                // fine without it
              }
              if (visibleRef.current && !document.hidden) ready.playVideo();
              [700, 1600, 3000].forEach((delay) => {
                nudgeTimers.push(
                  window.setTimeout(() => {
                    if (cancelled || !visibleRef.current || document.hidden) return;
                    const current = playerRef.current;
                    if (!current || typeof current.getPlayerState !== "function") return;
                    const state = current.getPlayerState();
                    if (state === 1 || state === 3) return;
                    current.mute();
                    current.playVideo();
                  }, delay),
                );
              });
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
      <div className="absolute inset-0" aria-hidden="true">
        {STARS.map((star, index) => (
          <span
            key={index}
            className="hero-star"
            style={
              {
                left: `${star.x}%`,
                top: `${star.y}%`,
                width: `${star.size}px`,
                height: `${star.size}px`,
                animationDelay: `${star.delay}s`,
                "--star-opacity": star.opacity,
              } as CSSProperties
            }
          />
        ))}
        <div className="hero-city-moon absolute right-[6%] top-6 h-12 w-12 rounded-full sm:right-[14%] sm:top-8 sm:h-20 sm:w-20" />
      </div>

      <Skyline buildings={FAR_BUILDINGS} base={200} fill="#2a1a45" windowOpacity={0.55} className="absolute inset-x-0 bottom-0 h-[62%] w-full" />

      <div className="absolute inset-x-0 top-3 flex flex-col items-center px-4 sm:top-5">
        {trailer ? (
          <Link
            key={trailer.youtubeKey}
            to={`/title/${encodeURIComponent(mediaItemToId(trailer.media))}`}
            className="billboard-link tabbable pointer-events-auto relative z-[4] block w-[min(72vw,320px)] transition-opacity duration-200 ease-out sm:w-[452px]"
            style={{ opacity: screenVisible ? 1 : 0, pointerEvents: screenVisible ? undefined : "none" }}>
            <div className="rounded-[20px] border-2 border-[#4b357a] bg-[#0e0a1c] p-1.5 shadow-[0_0_60px_rgba(236,72,153,0.3)]">
              <div className="billboard-screen relative aspect-video w-full overflow-hidden rounded-[14px] bg-black">
                <div key={trailer.youtubeKey} className="billboard-switch absolute inset-0">
                  {trailer.backdrop ? (
                    <div className="absolute inset-0 bg-cover bg-center" style={{ backgroundImage: `url(${trailer.backdrop})` }} />
                  ) : null}
                  <div
                    ref={hostRef}
                    className="billboard-player-host absolute inset-0 transition-opacity duration-300"
                    style={{ opacity: playing ? 1 : 0 }}
                  />
                </div>
                <span key={`${trailer.youtubeKey}-sweep`} className="billboard-sweep" aria-hidden="true" />
              </div>
              <div className="billboard-marquee mt-1.5 rounded-[12px] px-3 py-2">
                <div className="billboard-marquee-eyebrow">{t("home.hero.trendingLabel", { defaultValue: "Trending now" })}</div>
                <div className="billboard-title">{trailer.title}</div>
              </div>
            </div>
          </Link>
        ) : (
          <div className="relative z-[4] w-[min(72vw,320px)] rounded-[20px] border-2 border-[#4b357a] bg-[#0e0a1c] p-1.5 shadow-[0_0_60px_rgba(236,72,153,0.3)] sm:w-[452px]">
            <div className="billboard-screen relative aspect-video w-full overflow-hidden rounded-[14px] bg-black" />
          </div>
        )}
        <div className="relative z-[1] h-10 w-5 bg-gradient-to-b from-[#33235a] to-[#160f2b] sm:h-12" aria-hidden="true" />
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
