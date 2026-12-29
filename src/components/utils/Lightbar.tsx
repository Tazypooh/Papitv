import { CSSProperties, useEffect, useRef } from "react";
import "./Lightbar.css";

interface LightbarOptions {
  imgSrc?: string;
  horizontalMotion?: boolean;
  sizeRange?: [number, number];
}

class Particle {
  x = 0;

  y = 0;

  radius = 0;

  direction = 0;

  speed = 0;

  lifetime = 0;

  ran = 0;

  image: null | HTMLImageElement = null;

  size = 10;

  options: LightbarOptions;

  constructor(
    canvas: HTMLCanvasElement,
    options: LightbarOptions = {
      horizontalMotion: false,
      sizeRange: [10, 10],
    },
  ) {
    if (options.imgSrc) {
      this.image = new Image();
      this.image.src = options.imgSrc;
    }

    this.options = options;

    this.reset(canvas);
    this.initialize(canvas);
  }

  reset(canvas: HTMLCanvasElement) {
    this.x = Math.round((Math.random() * canvas.width) / 2 + canvas.width / 4);
    this.y = Math.random() * 100 + 5;

    this.radius = 1 + Math.floor(Math.random() * 0.5);
    this.direction = (Math.random() * Math.PI) / 2 + Math.PI / 4;
    this.speed = 0.02 + Math.random() * 0.08;

    const second = 60;
    this.lifetime = second * 3 + Math.random() * (second * 30);

    this.size = this.options.sizeRange ? Math.random() * (this.options.sizeRange[1] - this.options.sizeRange[0]) + this.options.sizeRange[0] : 10;

    if (this.options.horizontalMotion) {
      this.direction = Math.random() <= 0.5 ? 0 : Math.PI;
      this.lifetime = 30 * second;
    }

    this.ran = 0;
  }

  initialize(canvas: HTMLCanvasElement) {
    this.ran = Math.random() * this.lifetime;
    const baseSpeed = this.speed;
    this.speed = Math.random() * this.lifetime * baseSpeed;
    this.update(canvas);
    this.speed = baseSpeed;
  }

  update(canvas: HTMLCanvasElement) {
    this.ran += 1;

    const addX = this.speed * Math.cos(this.direction);
    const addY = this.speed * Math.sin(this.direction);
    this.x += addX;
    this.y += addY;

    if (this.ran > this.lifetime) {
      this.reset(canvas);
    }
  }

  render(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.beginPath();

    const x = this.ran / this.lifetime;
    const o = (x - x * x) * 4;
    ctx.globalAlpha = Math.max(0, o * 0.8);

    if (this.image) {
      ctx.translate(this.x, this.y);
      const w = this.size;
      const h = (this.image.naturalWidth / this.image.naturalHeight) * w;
      ctx.rotate(this.direction - Math.PI);
      ctx.drawImage(this.image, -w / 2, h, h, w);
    } else {
      ctx.ellipse(this.x, this.y, this.radius, this.radius * 1.5, this.direction, 0, Math.PI * 2);
      ctx.fillStyle = "white";
      ctx.fill();
    }
    ctx.restore();
  }
}

function ParticlesCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!canvasRef.current) return;
    const canvas = canvasRef.current;
    const particles: Particle[] = [];

    canvas.width = canvas.scrollWidth;
    canvas.height = canvas.scrollHeight;

    // Basic particle config
    const particleCount = 20;
    let imageParticleCount = particleCount;

    // Holiday overrides
    let imageOverride: { image: string; sizeRange?: [number, number] }[] = [];
    const date = new Date();
    const month = date.getMonth();
    const day = date.getDate();
    if (month === 11 && day >= 24 && day <= 26) {
      imageOverride = [
        {
          image: "/lightbar-images/snowflake.svg",
          sizeRange: [4, 15] as [number, number],
        },
        {
          image: "/lightbar-images/santa.png",
          sizeRange: [15, 30] as [number, number],
        },
      ];
    }

    // Fish easter egg
    const shouldShowFishie = Math.floor(Math.random() * 600) === 69;
    if (shouldShowFishie) {
      imageOverride = [
        {
          image: "/lightbar-images/fishie.png",
          sizeRange: [10, 11] as [number, number],
        },
      ];
      imageParticleCount = particleCount / 2;
    }

    // HOIST THE SAIL (of particles)!
    for (let i = 0; i < particleCount; i += 1) {
      const isImageParticle = imageOverride && i <= imageParticleCount;
      const randomImageIndex = Math.floor(Math.random() * imageOverride.length);
      const sizeRange = imageOverride[randomImageIndex]?.sizeRange;
      const src = imageOverride[randomImageIndex]?.image;
      const particle = new Particle(canvas, {
        imgSrc: isImageParticle ? src : undefined,
        horizontalMotion: src?.includes("fishie"),
        sizeRange,
      });
      particles.push(particle);
    }

    let shouldTick = true;
    let handle: ReturnType<typeof requestAnimationFrame> | null = null;
    function particlesLoop() {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      if (shouldTick) {
        for (const particle of particles) {
          particle.update(canvas);
        }
        shouldTick = false;
      }

      canvas.width = canvas.scrollWidth;
      canvas.height = canvas.scrollHeight;
      for (const particle of particles) {
        particle.render(canvas);
      }

      handle = requestAnimationFrame(particlesLoop);
    }
    const interval = setInterval(() => {
      shouldTick = true;
    }, 1e3 / 120); // tick 120 times a sec

    particlesLoop();

    return () => {
      if (handle) cancelAnimationFrame(handle);
      clearInterval(interval);
    };
  }, []);

  return <canvas className="particles" ref={canvasRef} />;
}

export function Lightbar(props: { className?: string }) {
  const lightbarRef = useRef<HTMLDivElement>(null);

  // Pulling up past the top of the page (wheel, trackpad, or finger drag at
  // scroll 0) lowers the sky just enough to reveal the saucer's cockpit.
  useEffect(() => {
    const el = lightbarRef.current;
    if (!el) return;
    const wide = window.matchMedia("(min-width: 1024px)");
    const maxPull = 112;
    let pull = 0;
    let touching = false;
    let touchStartY: number | null = null;
    let resetTimer: number | undefined;

    const clearReset = () => {
      if (resetTimer !== undefined) {
        window.clearTimeout(resetTimer);
        resetTimer = undefined;
      }
    };
    const apply = (value: number) => {
      pull = Math.max(0, Math.min(maxPull, value));
      el.style.setProperty("--lightbar-pull", `${pull}px`);
    };
    const scheduleReset = (delay: number) => {
      clearReset();
      resetTimer = window.setTimeout(() => {
        if (touching) return;
        apply(0);
        resetTimer = undefined;
      }, delay);
    };
    const onWheel = (event: WheelEvent) => {
      if (!wide.matches) return;
      if (window.scrollY > 0) {
        if (pull > 0) apply(0);
        return;
      }
      if (event.deltaY < 0) {
        clearReset();
        apply(pull + Math.min(64, -event.deltaY * 0.9));
        scheduleReset(2200);
      } else if (event.deltaY > 0 && pull > 0) {
        clearReset();
        const next = pull - Math.min(64, event.deltaY * 0.9);
        apply(next);
        if (next > 0) scheduleReset(1600);
      }
    };
    const onTouchStart = (event: TouchEvent) => {
      if (!wide.matches || window.scrollY > 0) return;
      touching = true;
      touchStartY = event.touches[0]?.clientY ?? null;
      clearReset();
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!touching || touchStartY === null || !wide.matches || window.scrollY > 0) return;
      const y = event.touches[0]?.clientY ?? touchStartY;
      const delta = y - touchStartY;
      if (delta > 0) {
        apply(delta * 0.85);
        if (event.cancelable) event.preventDefault();
      } else if (pull > 0) {
        apply(0);
      }
    };
    const onTouchEnd = () => {
      if (!touching) return;
      touching = false;
      touchStartY = null;
      if (pull > 0) scheduleReset(1400);
    };
    const onScroll = () => {
      if (window.scrollY > 0 && pull > 0) apply(0);
    };

    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      clearReset();
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  return (
    <div className="absolute inset-0 w-full h-[680px] overflow-hidden pointer-events-none -mt-64">
      <div className="max-w-screen w-full h-[680px] relative pt-64">
        <div className={props.className}>
          <div className="lightbar" ref={lightbarRef}>
            <ParticlesCanvas />
            <div className="lightbar-visual" />
            <div className="lightbar-ufo" aria-hidden="true">
              <span className="lightbar-ufo-beam" />
              <span className="lightbar-ufo-beam-core" />
              {[
                { offset: -158, y: 58, delay: 0.2, duration: 4.6, size: 3.4 },
                { offset: -122, y: 112, delay: 1.6, duration: 5.2, size: 4 },
                { offset: -88, y: 76, delay: 3.1, duration: 4.4, size: 3 },
                { offset: -52, y: 136, delay: 0.9, duration: 5.5, size: 4.2 },
                { offset: -18, y: 52, delay: 2.4, duration: 4.8, size: 3.2 },
                { offset: 18, y: 104, delay: 0.5, duration: 5.1, size: 3 },
                { offset: 52, y: 70, delay: 1.9, duration: 5.4, size: 4.2 },
                { offset: 88, y: 128, delay: 3.5, duration: 4.9, size: 3.2 },
                { offset: 124, y: 84, delay: 2.8, duration: 5.3, size: 4 },
                { offset: 158, y: 118, delay: 1.1, duration: 4.7, size: 3.4 },
              ].map((mote) => (
                <span
                  key={mote.offset}
                  className="lightbar-ufo-mote"
                  style={
                    {
                      "--mote-x": `${mote.offset}px`,
                      "--mote-y": `${mote.y}px`,
                      animationDelay: `${mote.delay}s`,
                      animationDuration: `${mote.duration}s`,
                      height: `${mote.size}px`,
                      width: `${mote.size}px`,
                    } as CSSProperties
                  }
                />
              ))}
              <div className="lightbar-ufo-cabin">
                <svg className="lightbar-ufo-scene" viewBox="0 0 240 80" aria-hidden="true">
                  <defs>
                    <linearGradient id="ufoAlienSkin" x1="0" y1="0" x2="0.7" y2="1">
                      <stop offset="0" stopColor="#c6ffd0" />
                      <stop offset="0.55" stopColor="#69dd83" />
                      <stop offset="1" stopColor="#39a658" />
                    </linearGradient>
                    <linearGradient id="ufoAlienBody" x1="0" y1="0" x2="0.5" y2="1">
                      <stop offset="0" stopColor="#6fe38a" />
                      <stop offset="1" stopColor="#2f8f4d" />
                    </linearGradient>
                    <linearGradient id="ufoCigar" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0" stopColor="#a9713d" />
                      <stop offset="1" stopColor="#6b3f1d" />
                    </linearGradient>
                    <radialGradient id="ufoEmber" cx="0.4" cy="0.4" r="0.65">
                      <stop offset="0" stopColor="#fff7cc" />
                      <stop offset="0.45" stopColor="#fb923c" />
                      <stop offset="1" stopColor="#ef4444" />
                    </radialGradient>
                    <radialGradient id="ufoCabinGlow" cx="0.5" cy="0.5" r="0.5">
                      <stop offset="0" stopColor="#db2777" stopOpacity="0.34" />
                      <stop offset="1" stopColor="#db2777" stopOpacity="0" />
                    </radialGradient>
                  </defs>

                  <ellipse cx="120" cy="54" rx="98" ry="30" fill="url(#ufoCabinGlow)" />

                  {/* Alien */}
                  <g>
                    <path d="M70 22 Q64 12 61 8" fill="none" stroke="#7fe096" strokeWidth="2.2" strokeLinecap="round" />
                    <circle cx="61" cy="7" r="2.6" fill="#dcffe4" stroke="#62d07d" strokeWidth="1" />
                    <path d="M84 22 Q89 12 93 9" fill="none" stroke="#7fe096" strokeWidth="2.2" strokeLinecap="round" />
                    <circle cx="94" cy="8" r="2.6" fill="#dcffe4" stroke="#62d07d" strokeWidth="1" />
                    <path
                      d="M67 58 C68 53 73 51 78 51 C83 51 88 53 89 58 L92 78 L64 78 Z"
                      fill="url(#ufoAlienBody)"
                      stroke="#2e8f4d"
                      strokeWidth="1.6"
                    />
                    <path
                      d="M78 16 C92 16 98 26 97 38 C96 49 87 56 78 64 C69 56 60 49 59 38 C58 26 64 16 78 16 Z"
                      fill="url(#ufoAlienSkin)"
                      stroke="#2c8a49"
                      strokeWidth="1.8"
                    />
                    <path d="M69 25 C72 21 77 19 82 20" fill="none" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" opacity="0.35" />
                    <ellipse cx="69.5" cy="39" rx="6.4" ry="8.4" transform="rotate(-12 69.5 39)" fill="#102019" />
                    <ellipse cx="86.5" cy="39" rx="6.4" ry="8.4" transform="rotate(12 86.5 39)" fill="#102019" />
                    <circle cx="67.5" cy="35.4" r="2" fill="#ffffff" opacity="0.9" />
                    <circle cx="84.5" cy="35.4" r="2" fill="#ffffff" opacity="0.9" />
                    <circle cx="71.5" cy="42.5" r="1.1" fill="#9df7b0" opacity="0.65" />
                    <circle cx="88.5" cy="42.5" r="1.1" fill="#9df7b0" opacity="0.65" />
                    <path d="M74 51 Q78 54 82 51" fill="none" stroke="#1e6d38" strokeWidth="1.6" strokeLinecap="round" />

                    <g className="lightbar-ufo-alien-wave">
                      <path d="M64 65 C58 60 53 52 50 45" fill="none" stroke="url(#ufoAlienSkin)" strokeWidth="6" strokeLinecap="round" />
                      <circle cx="49" cy="43" r="4.2" fill="#78e490" stroke="#2e8f4d" strokeWidth="1.2" />
                      <path d="M47 39 L45 35 M50 38 L50 34 M52 40 L55 37" fill="none" stroke="#69d884" strokeWidth="2" strokeLinecap="round" />
                    </g>

                    <path d="M89 64 C94 64 98 62 101 59" fill="none" stroke="#63d77e" strokeWidth="5" strokeLinecap="round" />
                    <circle cx="102" cy="58.5" r="3.2" fill="#7fe397" stroke="#2e8f4d" strokeWidth="1.1" />
                    <path d="M104 58 L115 53.5" fill="none" stroke="url(#ufoCigar)" strokeWidth="3.4" strokeLinecap="round" />
                    <circle cx="115.5" cy="53.2" r="2" fill="url(#ufoEmber)" />
                    <circle className="lightbar-ufo-smoke lightbar-ufo-smoke--tiny" cx="118" cy="50" r="2.6" />
                  </g>

                  {/* Pimp bird — exact artwork from the loading screen, scaled into the cabin */}
                  <g transform="translate(122 14.5) scale(0.4)">
                    <g transform="translate(0 30)">
                      <svg width="144.10576" height="144.91623" viewBox="0 0 144.10576 144.91623" overflow="visible">
                        <g transform="translate(-164.41679,-112.94712)">
                          <path
                            d="M166.9168,184.02633c0,-36.49454 35.0206,-66.07921 72.05288,-66.07921c37.03228,0 67.05288,29.58467 67.05288,66.07921c0,6.94489 -1.08716,13.63956 -3.10292,19.92772c-2.71464,8.46831 -7.1134,16.19939 -12.809,22.81158c-2.31017,2.68194 -7.54471,12.91599 -7.54471,12.91599c0,0 -5.46714,-1.18309 -8.44434,0.6266c-3.86867,2.35159 -10.95356,10.86714 -10.95356,10.86714c0,0 -6.96906,-3.20396 -9.87477,-2.58085c-2.64748,0.56773 -6.72538,5.77072 -6.72538,5.77072c0,0 -5.5023,-4.25969 -7.5982,-4.25969c-3.08622,0 -9.09924,3.48259 -9.09924,3.48259c0,0 -6.0782,-5.11244 -9.00348,-5.91884c-4.26461,-1.17561 -12.23343,0.75049 -12.23343,0.75049c0,0 -5.18164,-8.26065 -7.60688,-9.90388c-3.50443,-2.37445 -8.8271,-3.95414 -8.8271,-3.95414c0,0 -5.33472,-8.81718 -7.27019,-11.40895c-4.81099,-6.44239 -13.46422,-9.83437 -15.65729,-17.76175c-1.53558,-5.55073 -2.35527,-21.36472 -2.35527,-21.36472z"
                            fill="#f7f0ff"
                            stroke="#2b1634"
                            strokeWidth="5"
                          />
                          <path
                            d="M167.94713,180c0,-37.03228 35.0206,-67.05288 72.05288,-67.05288c37.03228,0 67.05288,30.0206 67.05288,67.05288c0,7.04722 -1.08716,13.84053 -3.10292,20.22135c-2.71464,8.59309 -7.1134,16.43809 -12.809,23.14771c-2.31017,2.72146 -7.54471,13.1063 -7.54471,13.1063c0,0 -5.46714,-1.20052 -8.44434,0.63584c-3.86867,2.38624 -10.95356,11.02726 -10.95356,11.02726c0,0 -6.96906,-3.25117 -9.87477,-2.61888c-2.64748,0.5761 -6.72538,5.85575 -6.72538,5.85575c0,0 -5.5023,-4.32246 -7.5982,-4.32246c-3.08622,0 -9.09924,3.5339 -9.09924,3.5339c0,0 -6.0782,-5.18777 -9.00348,-6.00605c-4.26461,-1.19293 -12.23343,0.76155 -12.23343,0.76155c0,0 -5.18164,-8.38236 -7.60688,-10.04981c-3.50443,-2.40943 -8.8271,-4.0124 -8.8271,-4.0124c0,0 -5.33472,-8.9471 -7.27019,-11.57706c-4.81099,-6.53732 -13.46422,-9.97928 -15.65729,-18.02347c-1.53558,-5.63252 -2.35527,-21.67953 -2.35527,-21.67953z"
                            fill="#f7f0ff"
                            stroke="none"
                          />
                        </g>
                        <g>
                          <g className="pimp-flap pimp-flap-left">
                            <path
                              d="M14,26 C6,42 3,80 2,128 L2,142 L50,142 C48,118 44,80 40,46 C32,38 22,30 14,26 Z"
                              fill="#ec4899"
                              stroke="#be185d"
                              strokeWidth="2.5"
                              strokeLinejoin="round"
                            />
                            <g fill="#f9a8d4">
                              <circle cx="18" cy="24" r="9" />
                              <circle cx="28" cy="28" r="9" />
                              <circle cx="38" cy="34" r="8" />
                              <circle cx="40" cy="48" r="5" />
                              <circle cx="41.5" cy="62" r="5" />
                              <circle cx="42.5" cy="76" r="5" />
                              <circle cx="43.5" cy="90" r="5" />
                              <circle cx="44.5" cy="104" r="5" />
                              <circle cx="46" cy="118" r="5" />
                              <circle cx="48" cy="132" r="5.5" />
                              <circle cx="8" cy="140" r="9" />
                              <circle cx="24" cy="140" r="9" />
                              <circle cx="40" cy="140" r="9" />
                              <circle cx="52" cy="140" r="8" />
                            </g>
                          </g>
                          <g className="pimp-flap pimp-flap-right">
                            <path
                              d="M130,26 C138,42 141,80 142,128 L142,142 L94,142 C96,118 100,80 104,46 C112,38 122,30 130,26 Z"
                              fill="#ec4899"
                              stroke="#be185d"
                              strokeWidth="2.5"
                              strokeLinejoin="round"
                            />
                            <g fill="#f9a8d4">
                              <circle cx="126" cy="24" r="9" />
                              <circle cx="116" cy="28" r="9" />
                              <circle cx="106" cy="34" r="8" />
                              <circle cx="104" cy="48" r="5" />
                              <circle cx="102.5" cy="62" r="5" />
                              <circle cx="101.5" cy="76" r="5" />
                              <circle cx="100.5" cy="90" r="5" />
                              <circle cx="99.5" cy="104" r="5" />
                              <circle cx="98" cy="118" r="5" />
                              <circle cx="96" cy="132" r="5.5" />
                              <circle cx="136" cy="140" r="9" />
                              <circle cx="120" cy="140" r="9" />
                              <circle cx="104" cy="140" r="9" />
                              <circle cx="92" cy="140" r="8" />
                              <circle cx="136" cy="60" r="8" />
                            </g>
                          </g>
                          <g fill="#fcd34d" stroke="#b45309" strokeWidth="1.4">
                            <circle cx="46" cy="52" r="2.8" />
                            <circle cx="53" cy="56" r="2.8" />
                            <circle cx="60" cy="60" r="2.8" />
                            <circle cx="67" cy="62" r="3" />
                            <circle cx="74" cy="63" r="3" />
                            <circle cx="81" cy="62" r="3" />
                            <circle cx="88" cy="60" r="2.8" />
                            <circle cx="95" cy="56" r="2.8" />
                            <circle cx="102" cy="52" r="2.8" />
                          </g>
                        </g>
                      </svg>
                    </g>

                    <g transform="translate(27 0)">
                      <svg width="115.68559" height="88.29441" viewBox="0 0 115.68559 88.29441" overflow="visible">
                        <g transform="translate(-191.87889,-75.62023)">
                          <path
                            d="M195.12889,128.77752c0,-26.96048 21.33334,-48.81626 47.64934,-48.81626c26.316,0 47.64935,21.85578 47.64935,48.81626c0,0.60102 -9.22352,20.49284 -9.22352,20.49284l-7.75885,0.35623l-7.59417,6.15039l-8.64295,-1.74822l-11.70703,6.06119l-6.38599,-4.79382l-6.45999,2.36133l-7.01451,-7.38888l-8.11916,1.29382l-6.19237,-6.07265l-7.6263,-1.37795l-4.19835,-7.87062l-4.24236,-4.16907c0,0 -0.13314,-2.0999 -0.13314,-3.29458z"
                            fill="none"
                            stroke="#2b1634"
                            strokeWidth="5"
                            strokeLinecap="butt"
                          />
                          <path
                            d="M195.31785,124.43649c0,-26.96048 21.33334,-48.81626 47.64934,-48.81626c26.316,0 47.64935,21.85578 47.64935,48.81626c0,1.03481 -0.08666,2.8866 -0.08666,2.8866c0,0 16.8538,15.99287 16.21847,17.23929c-0.66726,1.30905 -23.05667,-4.14265 -23.05667,-4.14265l-2.29866,4.5096l-7.75885,0.35623l-7.59417,6.15039l-8.64295,-1.74822l-11.70703,6.06119l-6.38599,-4.79382l-6.45999,2.36133l-7.01451,-7.38888l-8.11916,1.29382l-6.19237,-6.07265l-7.6263,-1.37795l-4.19835,-7.87062l-4.24236,-4.16907c0,0 -0.13314,-2.0999 -0.13314,-3.29458z"
                            fill="#f7f0ff"
                            stroke="none"
                          />
                          <path
                            d="M271.10348,122.46768l10.06374,-3.28166l24.06547,24.28424"
                            fill="none"
                            stroke="#ffb86b"
                            strokeWidth="6"
                            strokeLinecap="round"
                          />
                          <path
                            d="M306.56448,144.85764l-41.62024,-8.16845l2.44004,-7.87698"
                            fill="none"
                            stroke="#8a4a1e"
                            strokeWidth="3.5"
                            strokeLinecap="round"
                          />
                          <path
                            d="M276.02738,115.72434c-0.66448,-4.64715 2.56411,-8.95308 7.21127,-9.61756c4.64715,-0.66448 8.95309,2.56411 9.61757,7.21126c0.46467,3.24972 -1.94776,8.02206 -5.96624,9.09336c-2.11289,-1.73012 -5.08673,-5.03426 -5.08673,-5.03426c0,0 -4.12095,1.16329 -4.60481,1.54229c-0.16433,-0.04891 -0.62732,-0.38126 -0.72803,-0.61269c-0.30602,-0.70328 -0.36302,-2.02286 -0.44303,-2.58239z"
                            fill="#ffffff"
                            stroke="none"
                          />
                          <path
                            d="M242.49281,125.6424c0,-4.69442 3.80558,-8.5 8.5,-8.5c4.69442,0 8.5,3.80558 8.5,8.5c0,4.69442 -3.80558,8.5 -8.5,8.5c-4.69442,0 -8.5,-3.80558 -8.5,-8.5z"
                            fill="#2b1634"
                            stroke="none"
                          />
                          <circle cx="252" cy="122" r="3" fill="#ffffff" stroke="none" />
                          <circle cx="285" cy="115" r="4.6" fill="#2b1634" stroke="none" />
                          <circle cx="287" cy="113" r="1.6" fill="#ffffff" stroke="none" />
                          <circle cx="284.5" cy="114.5" r="12.5" fill="none" stroke="#fcd34d" strokeWidth="2.8" />
                          <path d="M276,109 A12 12 0 0 1 283,104.5" fill="none" stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" opacity="0.55" />
                          <g fill="#fcd34d" stroke="#b45309" strokeWidth="0.8">
                            <circle cx="275" cy="127" r="2.1" />
                            <circle cx="272" cy="132" r="2.1" />
                            <circle cx="269" cy="137" r="2.1" />
                            <circle cx="266" cy="142" r="2.1" />
                            <circle cx="264" cy="147" r="2.1" />
                          </g>
                        </g>
                        <g>
                          <path
                            d="M30,10 C28,-6 34,-20 46,-20 L64,-20 C76,-20 82,-6 80,10 Z"
                            fill="#8b5cf6"
                            stroke="#4c1d95"
                            strokeWidth="3"
                            strokeLinejoin="round"
                          />
                          <path d="M31,1 L79,1 L80,10 L30,10 Z" fill="#ec4899" />
                          <rect x="51" y="1.5" width="9" height="8.5" rx="1.5" fill="#fcd34d" stroke="#b45309" strokeWidth="1" />
                          <path
                            d="M74,2 C90,-10 103,-23 114,-34 C105,-15 99,5 88,13 Z"
                            fill="#fcd34d"
                            stroke="#b45309"
                            strokeWidth="2"
                            strokeLinejoin="round"
                          />
                          <path d="M80,5 C88,-5 97,-16 106,-27" fill="none" stroke="#b45309" strokeWidth="1.5" strokeLinecap="round" />
                          <ellipse cx="55" cy="8" rx="49" ry="9.5" fill="#8b5cf6" stroke="#4c1d95" strokeWidth="3" />
                        </g>
                        <g>
                          <g transform="translate(14,-8)">
                            <path className="pimp-sparkle" d="M0,-5 L1.4,-1.4 L5,0 L1.4,1.4 L0,5 L-1.4,1.4 L-5,0 L-1.4,-1.4 Z" />
                          </g>
                          <g transform="translate(102,-26) scale(0.8)">
                            <path
                              className="pimp-sparkle"
                              style={{ animationDelay: "-0.45s" }}
                              d="M0,-5 L1.4,-1.4 L5,0 L1.4,1.4 L0,5 L-1.4,1.4 L-5,0 L-1.4,-1.4 Z"
                            />
                          </g>
                        </g>
                        <g>
                          <path d="M150,48 L104,64" fill="none" stroke="#8b5a2b" strokeWidth="10" strokeLinecap="round" />
                          <path d="M111.6,56.1 L114.8,65.5" fill="none" stroke="#fcd34d" strokeWidth="3.5" strokeLinecap="round" />
                          <circle className="pimp-ember" cx="150" cy="48" r="5" fill="#fb923c" />
                          <circle cx="150" cy="48" r="2.4" fill="#fde68a" />
                        </g>
                        <g>
                          <circle className="pimp-puff" cx="153" cy="41" r="4.5" />
                          <circle className="pimp-puff" cx="154" cy="38" r="5.5" />
                          <circle className="pimp-puff" cx="152" cy="39" r="5" />
                          <circle className="pimp-puff" cx="155" cy="37" r="5.5" />
                        </g>
                      </svg>
                    </g>

                    <g transform="translate(124 76)">
                      <svg width="40" height="150" viewBox="0 0 40 150" overflow="visible">
                        <path d="M20,24 L23,138" fill="none" stroke="#fcd34d" strokeWidth="6" strokeLinecap="round" />
                        <path d="M23,132 L23,142" fill="none" stroke="#b45309" strokeWidth="6" strokeLinecap="round" />
                        <circle cx="20" cy="15" r="11" fill="#f472b6" stroke="#be185d" strokeWidth="3" />
                        <circle cx="16" cy="11" r="3" fill="#ffffff" opacity="0.7" />
                        <path d="M13,29 L27,29" fill="none" stroke="#fcd34d" strokeWidth="4" strokeLinecap="round" />
                        <g transform="translate(34,2) scale(0.9)">
                          <path
                            className="pimp-sparkle"
                            style={{ animationDelay: "-0.75s" }}
                            d="M0,-5 L1.4,-1.4 L5,0 L1.4,1.4 L0,5 L-1.4,1.4 L-5,0 L-1.4,-1.4 Z"
                          />
                        </g>
                      </svg>
                    </g>
                  </g>

                  <g fill="#fde68a">
                    <g transform="translate(42 18)">
                      <path
                        className="lightbar-ufo-sparkle"
                        d="M0,-4 L1.1,-1.1 L4,0 L1.1,1.1 L0,4 L-1.1,1.1 L-4,0 L-1.1,-1.1 Z"
                      />
                    </g>
                    <g transform="translate(110 14)">
                      <path
                        className="lightbar-ufo-sparkle"
                        style={{ animationDelay: "-0.9s" }}
                        d="M0,-3 L0.8,-0.8 L3,0 L0.8,0.8 L0,3 L-0.8,0.8 L-3,0 L-0.8,-0.8 Z"
                      />
                    </g>
                    <g transform="translate(198 42)">
                      <path
                        className="lightbar-ufo-sparkle"
                        style={{ animationDelay: "-1.8s" }}
                        d="M0,-3.5 L1,-1 L3.5,0 L1,1 L0,3.5 L-1,1 L-3.5,0 L-1,-1 Z"
                      />
                    </g>
                  </g>
                </svg>
              </div>
              <div className="lightbar-ufo-hull">
                {[
                  { left: 14, top: 52, delay: 0 },
                  { left: 26, top: 68, delay: 0.55 },
                  { left: 38, top: 78, delay: 1.1 },
                  { left: 50, top: 82, delay: 0.3 },
                  { left: 62, top: 78, delay: 0.85 },
                  { left: 74, top: 68, delay: 0.15 },
                  { left: 86, top: 52, delay: 0.7 },
                ].map((light) => (
                  <span
                    key={light.left}
                    className="lightbar-ufo-light"
                    style={{ left: `${light.left}%`, top: `${light.top}%`, animationDelay: `${light.delay}s` }}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
