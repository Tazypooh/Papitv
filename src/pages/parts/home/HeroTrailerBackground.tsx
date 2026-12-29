import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { mediaItemToId } from "@/backend/metadata/tmdb";
import { loadTrendingTrailer, TrendingTrailer } from "@/backend/metadata/trailers";
import { Icon, Icons } from "@/components/Icon";

import { createTrailerParticles, loadParticleImage } from "./trailerParticles";

// Plays a trailer for a random trending title behind the home hero: muted,
// looping and without controls. The player only fades in once the video is
// actually playing, so a blocked autoplay, a dead embed or no connection just
// leaves the title's backdrop on screen. The title rotates every so often.

const START_DELAY_MS = 1400;
const ROTATE_MS = 30000;
const NEXT_RETRY_MS = 20000;
const VIDEO_SHOW_DELAY_MS = 700;
// The old trailer dissolves into motes that get sucked into the beam, a beat of
// empty sky follows, then the motes are spat back out and settle into the next
// trailer's picture.
const SUCK_MS = 1500;
const GAP_MS = 150;
const PROJECT_MS = 2200;
// Where the saucer's beam sits, as a fraction of the hero: the glowing lights
// under the hull, top centre. The motes come out of and go back into this point.
const BEAM_X = 0.5;
const BEAM_Y = 0.105;
const SEEN_LIMIT = 16;
// The YouTube player is laid out as a 720p screen (so YouTube streams a sharp
// picture) and then scaled with CSS to cover the hero.
const PLAYER_WIDTH = 1280;
const PLAYER_HEIGHT = 720;
const YOUTUBE_API_URL = "https://www.youtube.com/iframe_api";

interface YouTubePlayer {
  destroy: () => void;
  loadVideoById: (videoId: string) => void;
  mute: () => void;
  playVideo: () => void;
  pauseVideo: () => void;
  getPlayerState?: () => number;
  getIframe?: () => HTMLIFrameElement;
  setPlaybackQuality?: (quality: string) => void;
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

export function HeroTrailerBackground() {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const scaledRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const particlesCanvasRef = useRef<HTMLCanvasElement>(null);

  const [trailer, setTrailer] = useState<TrendingTrailer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [phase, setPhase] = useState<"idle" | "wait" | "suck" | "project">("idle");

  const mountedRef = useRef(true);
  const visibleRef = useRef(true);
  const loadingRef = useRef(false);
  const queuedRef = useRef(false);
  const shownRef = useRef(false);
  const seenRef = useRef<Set<string>>(new Set());
  const playerRef = useRef<YouTubePlayer | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const swapTimerRef = useRef<number | null>(null);
  const phaseTimerRef = useRef<number | null>(null);
  const currentBackdropRef = useRef<string | undefined>(undefined);
  const particleSystemRef = useRef<ReturnType<typeof createTrailerParticles> | null>(null);
  const runIdRef = useRef(0);

  // Tells the saucer's beam (in the navigation lightbar) to flare while a
  // trailer is pulled up or beamed back down.
  useEffect(() => {
    const root = document.documentElement;
    if (phase === "suck" || phase === "project") root.setAttribute("data-trailer-phase", phase);
    else root.removeAttribute("data-trailer-phase");
    return () => root.removeAttribute("data-trailer-phase");
  }, [phase]);

  // Canvas for the motes that carry the picture in and out of the beam.
  useEffect(() => {
    const canvas = particlesCanvasRef.current;
    if (!canvas) return undefined;
    const system = createTrailerParticles(canvas);
    particleSystemRef.current = system;
    system.resize();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => system.resize());
      observer.observe(canvas);
    }
    window.addEventListener("resize", system.resize);
    window.addEventListener("orientationchange", system.resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", system.resize);
      window.removeEventListener("orientationchange", system.resize);
      system.stop();
      particleSystemRef.current = null;
    };
  }, []);

  // The trailer is beamed in and out of the saucer: the old picture breaks up
  // into motes and gets sucked up, then the next one is spat out and gathers.
  const showTrailer = useCallback((next: TrendingTrailer) => {
    if (swapTimerRef.current) {
      window.clearTimeout(swapTimerRef.current);
      swapTimerRef.current = null;
    }
    if (phaseTimerRef.current) {
      window.clearTimeout(phaseTimerRef.current);
      phaseTimerRef.current = null;
    }
    setPlaying(false);

    const reducedMotion =
      typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const nextImage = loadParticleImage(next.backdrop);
    runIdRef.current += 1;
    const runId = runIdRef.current;

    const projectNext = () => {
      if (!mountedRef.current || runId !== runIdRef.current) return;
      currentBackdropRef.current = next.backdrop;
      // Hide the stage straight away so the new still can never peek out
      // before its motes have been spat out and assembled.
      setPhase("wait");
      setTrailer(next);

      let started = false;
      const begin = (image: HTMLImageElement | null) => {
        if (started || !mountedRef.current || runId !== runIdRef.current) return;
        started = true;
        window.clearTimeout(waitTimer);
        setPhase("project");
        if (!reducedMotion) {
          particleSystemRef.current?.play({
            mode: "project",
            duration: PROJECT_MS,
            image,
            originX: BEAM_X,
            originY: BEAM_Y,
          });
        }
        if (phaseTimerRef.current) window.clearTimeout(phaseTimerRef.current);
        phaseTimerRef.current = window.setTimeout(() => {
          phaseTimerRef.current = null;
          if (mountedRef.current) setPhase("idle");
        }, PROJECT_MS);
      };

      // Give the still a moment to arrive so the motes start with the beam,
      // then fall back to the generic sparkle if it is slow.
      const waitTimer = window.setTimeout(() => begin(null), 450);
      void nextImage.then((image) => begin(image));
    };

    if (!shownRef.current) {
      shownRef.current = true;
      projectNext();
      return;
    }

    // Dissolve the current picture into motes and pull them up into the beam.
    setPhase("suck");
    const currentImage = loadParticleImage(currentBackdropRef.current);
    void currentImage.then((image) => {
      if (!mountedRef.current || reducedMotion) return;
      particleSystemRef.current?.play({
        mode: "suck",
        duration: SUCK_MS,
        image,
        originX: BEAM_X,
        originY: BEAM_Y,
      });
    });
    swapTimerRef.current = window.setTimeout(() => {
      swapTimerRef.current = null;
      // Empty sky for a beat, so the old trailer is completely gone.
      particleSystemRef.current?.stop();
      projectNext();
    }, SUCK_MS + GAP_MS);
  }, []);

  const loadNext = useCallback(async (): Promise<void> => {
    if (!mountedRef.current) return;
    if (loadingRef.current) {
      queuedRef.current = true;
      return;
    }
    // Do not fetch or spin up another player while the hero is off-screen.
    if (!visibleRef.current || document.hidden) {
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = null;
        void loadNext();
      }, 4000);
      return;
    }
    loadingRef.current = true;
    try {
      if (seenRef.current.size >= SEEN_LIMIT) seenRef.current.clear();
      const next = await loadTrendingTrailer(seenRef.current);
      if (!mountedRef.current) return;
      if (!next) {
        if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          void loadNext();
        }, NEXT_RETRY_MS);
        return;
      }
      seenRef.current.add(`${next.media.type}:${next.media.id}`);
      showTrailer(next);
    } finally {
      loadingRef.current = false;
      if (queuedRef.current && mountedRef.current) {
        queuedRef.current = false;
        window.setTimeout(() => void loadNext(), 120);
      }
    }
  }, [showTrailer]);

  // Kick off the first title once the page has settled, then keep rotating.
  useEffect(() => {
    mountedRef.current = true;
    const startTimer = window.setTimeout(() => {
      void loadNext();
    }, START_DELAY_MS);
    return () => {
      mountedRef.current = false;
      window.clearTimeout(startTimer);
      if (retryTimerRef.current) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (swapTimerRef.current) {
        window.clearTimeout(swapTimerRef.current);
        swapTimerRef.current = null;
      }
      if (phaseTimerRef.current) {
        window.clearTimeout(phaseTimerRef.current);
        phaseTimerRef.current = null;
      }
    };
  }, [loadNext]);

  // Size the 16:9 player so it always covers the hero, and pause it when the
  // hero is scrolled away or the app goes to the background.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const updateScale = () => {
      const scaled = scaledRef.current;
      if (!scaled) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const scale = Math.max(rect.width / PLAYER_WIDTH, rect.height / PLAYER_HEIGHT);
      scaled.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
    };
    updateScale();

    const applyPlayback = () => {
      const player = playerRef.current;
      // The YouTube API only adds playVideo/pauseVideo to the player object
      // once it is ready, so it may still be a bare player here.
      if (!player || typeof player.pauseVideo !== "function") return;
      if (visibleRef.current && !document.hidden) {
        player.mute();
        player.playVideo();
      } else {
        player.pauseVideo();
      }
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(updateScale);
      resizeObserver.observe(container);
    }
    window.addEventListener("resize", updateScale);
    window.addEventListener("orientationchange", updateScale);

    let intersectionObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          visibleRef.current = entries.some((entry) => entry.isIntersecting);
          applyPlayback();
        },
        { threshold: 0.02 },
      );
      intersectionObserver.observe(container);
    }
    const onVisibility = () => applyPlayback();
    document.addEventListener("visibilitychange", onVisibility);

    // If autoplay was blocked, the first tap or key press on the page lets the
    // muted trailer start.
    const onGesture = () => applyPlayback();
    window.addEventListener("pointerdown", onGesture, { passive: true });
    window.addEventListener("keydown", onGesture);

    return () => {
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      window.removeEventListener("resize", updateScale);
      window.removeEventListener("orientationchange", updateScale);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", onGesture);
      window.removeEventListener("keydown", onGesture);
    };
  }, []);

  // One player per trailer: the previous one is torn down before the next
  // title starts, and each title gets its own rotation timer.
  useEffect(() => {
    if (!trailer) return undefined;
    let cancelled = false;
    let showTimer: number | null = null;
    let rotateTimer: number | null = null;
    let wasPlaying = false;
    const nudgeTimers: number[] = [];

    const rotate = () => {
      if (!cancelled) void loadNext();
    };

    rotateTimer = window.setTimeout(rotate, ROTATE_MS);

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
              // Ask for HD when the connection can carry it; YouTube still
              // adapts down if the network is weak.
              try {
                const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
                const fast = !connection?.saveData && !/^(slow-2g|2g|3g)$/.test(connection?.effectiveType ?? "");
                if (fast && typeof ready.setPlaybackQuality === "function") ready.setPlaybackQuality("hd720");
              } catch {
                // quality hint is optional
              }
              // Make sure the iframe carries the autoplay permission (needed by
              // Safari for a muted video inside an iframe to start on its own).
              try {
                const iframe = typeof ready.getIframe === "function" ? ready.getIframe() : null;
                if (iframe) iframe.setAttribute("allow", "autoplay; encrypted-media; picture-in-picture");
              } catch {
                // keep going without it
              }
              if (visibleRef.current && !document.hidden) ready.playVideo();
              // YouTube sometimes drops the first play call while its player is
              // still settling. Nudge it a few times if it has not started.
              [700, 1600, 3200].forEach((delay) => {
                nudgeTimers.push(
                  window.setTimeout(() => {
                    if (cancelled || !visibleRef.current || document.hidden) return;
                    const current = playerRef.current;
                    if (!current || typeof current.getPlayerState !== "function") return;
                    const state = current.getPlayerState();
                    if (state === 1 || state === 3) return; // playing or buffering
                    current.mute();
                    current.playVideo();
                  }, delay),
                );
              });
            },
            onStateChange: (event) => {
              if (cancelled) return;
              if (event.data === 1) {
                wasPlaying = true;
                if (showTimer) window.clearTimeout(showTimer);
                showTimer = window.setTimeout(() => {
                  if (!cancelled) setPlaying(true);
                }, VIDEO_SHOW_DELAY_MS);
              } else if (event.data === 2) {
                setPlaying(false);
              } else if (event.data === 0 && wasPlaying) {
                rotate();
              }
            },
            onError: () => {
              // Leave the backdrop up until the normal rotation: rotating now
              // would cut the beam transition short when embeds are blocked.
              if (cancelled) return;
              setPlaying(false);
            },
          },
        });
        playerRef.current = player;
      } catch {
        // YouTube blocked or offline: the backdrop stays as it is.
      }
    };
    // Build the YouTube player once the particle show is over, so its heavy
    // setup never lands while motes are flying around.
    const playerDelay = window.setTimeout(() => {
      void startPlayer();
    }, PROJECT_MS + 100);

    return () => {
      cancelled = true;
      window.clearTimeout(playerDelay);
      if (showTimer) window.clearTimeout(showTimer);
      if (rotateTimer) window.clearTimeout(rotateTimer);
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
  }, [trailer, loadNext]);

  return (
    <>
      <div ref={containerRef} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="trailer-stage absolute inset-0" data-phase={phase}>
          <div className={`absolute inset-0 transition-opacity duration-1000 ${playing ? "opacity-55" : "opacity-80"}`}>
            {trailer?.backdrop ? (
              <div
                key={trailer.backdrop}
                className="trailer-backdrop absolute inset-0 bg-cover bg-center"
                style={{ backgroundImage: `url(${trailer.backdrop})` }}
              />
            ) : null}
          </div>
          <div
            ref={scaledRef}
            className="absolute left-1/2 top-1/2 will-change-transform"
            style={{
              width: PLAYER_WIDTH,
              height: PLAYER_HEIGHT,
              transform: "translate(-50%, -50%)",
              opacity: playing ? 1 : 0,
              transition: playing ? "opacity 1400ms ease" : "opacity 550ms ease",
            }}>
            <div ref={hostRef} className="trailer-player-host h-full w-full" />
          </div>
        </div>
        <div className="absolute inset-0 bg-gradient-to-t from-background-main via-background-main/30 to-background-main/20" />
        <div className="trailer-vignette absolute inset-0" />
        <div className={`trailer-flash absolute inset-0 ${phase === "suck" || phase === "project" ? "trailer-flash-active" : ""}`} />
        <canvas ref={particlesCanvasRef} className="trailer-particles absolute inset-0 h-full w-full" />
        <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-background-main to-transparent" />
      </div>
      {trailer ? (
        <div
          // The title fades in as the picture does (not before, not long after),
          // and stays for the whole rest of the cycle so it can be read.
          style={{ transitionDelay: phase === "project" ? `${Math.round(PROJECT_MS * 0.6)}ms` : "0ms" }}
          className={`pointer-events-none absolute inset-x-0 top-[84px] z-10 flex justify-center px-4 transition-opacity duration-700 sm:top-[88px] ${
            phase === "suck" || phase === "wait" ? "opacity-0" : "opacity-100"
          }`}>
          <Link
            key={trailer.youtubeKey}
            to={`/title/${encodeURIComponent(mediaItemToId(trailer.media))}`}
            className="trailer-pill tabbable pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full border border-white/20 bg-black/75 px-3 py-1.5 text-xs font-semibold text-white shadow-lg shadow-black/40 backdrop-blur-md transition-colors hover:bg-black/85">
            <Icon icon={Icons.PLAY} className="text-[0.6rem] text-buttons-purple" />
            <span className="truncate">{t("home.hero.trendingNow", { title: trailer.title })}</span>
          </Link>
        </div>
      ) : null}
    </>
  );
}
