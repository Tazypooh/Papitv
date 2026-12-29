// Particle effects for the hero trailer: the old picture breaks up into motes
// that get pulled up into the saucer's beam, then the next picture is spat out
// as motes that gather into it. Pure canvas, only runs during a transition.

export interface TrailerParticleOptions {
  mode: "suck" | "project";
  /** How long the whole effect runs, in ms. */
  duration: number;
  /** The still to sample the motes from. Without one, a generic sparkle is used. */
  image?: HTMLImageElement | null;
  /** The beam's position as a fraction of the canvas (0-1). */
  originX: number;
  originY: number;
}

interface Particle {
  x: number;
  y: number;
  size: number;
  color: string;
  /** Delay before this mote starts, as a fraction of the run. */
  delay: number;
  wobble: number;
  brightness: number;
}

interface ActiveRun {
  mode: "suck" | "project";
  duration: number;
  particles: Particle[];
  originX: number;
  originY: number;
  start: number;
}

const imageCache = new Map<string, Promise<HTMLImageElement | null>>();

/** Loads a still for sampling, keeping it around for the next time it is shown. */
export function loadParticleImage(url: string | undefined): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  const cached = imageCache.get(url);
  if (cached) return cached;
  const promise = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
  imageCache.set(url, promise);
  if (imageCache.size > 32) {
    const oldest = imageCache.keys().next().value as string | undefined;
    if (oldest) imageCache.delete(oldest);
  }
  return promise;
}

function sampleImage(
  image: HTMLImageElement,
  width: number,
  height: number,
  options: TrailerParticleOptions,
): Particle[] {
  const sw = image.naturalWidth || image.width;
  const sh = image.naturalHeight || image.height;
  if (!sw || !sh) return [];

  const cols = width < 700 ? 30 : 52;
  const rows = Math.max(8, Math.min(46, Math.round(cols * (height / width))));
  const off = document.createElement("canvas");
  off.width = cols;
  off.height = rows;
  const offCtx = off.getContext("2d");
  if (!offCtx) return [];

  const scale = Math.max(cols / sw, rows / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  offCtx.drawImage(image, (cols - dw) / 2, (rows - dh) / 2, dw, dh);

  let data: Uint8ClampedArray;
  try {
    data = offCtx.getImageData(0, 0, cols, rows).data;
  } catch {
    return [];
  }

  const particles: Particle[] = [];
  const originX = options.originX * width;
  const originY = options.originY * height;
  const maxDist = Math.hypot(width, height) || 1;
  const cellW = width / cols;
  const cellH = height / rows;

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const i = (row * cols + col) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a < 60) continue;
      const lum = 0.3 * r + 0.6 * g + 0.15 * b;
      if (lum < 22) continue;
      if (Math.random() < 0.22) continue;

      const x = (col + 0.5) * cellW + (Math.random() - 0.5) * cellW;
      const y = (row + 0.5) * cellH + (Math.random() - 0.5) * cellH;
      const dist = Math.hypot(x - originX, y - originY) / maxDist;
      const delay = options.mode === "suck" ? 0.04 + dist * 0.36 + Math.random() * 0.06 : Math.random() * 0.14;
      const lift = 0.95 + Math.random() * 0.4;

      particles.push({
        x,
        y,
        size: Math.max(0.9, Math.min(cellW, cellH) * (0.2 + Math.random() * 0.22)),
        color: `${Math.min(255, Math.round(r * lift))},${Math.min(255, Math.round(g * lift))},${Math.min(255, Math.round(b * lift))}`,
        delay,
        wobble: (Math.random() - 0.5) * (options.mode === "suck" ? 30 : 20),
        brightness: 0.55 + Math.random() * 0.45,
      });
    }
  }
  return particles;
}

function fallbackParticles(width: number, height: number, options: TrailerParticleOptions): Particle[] {
  const count = width < 700 ? 100 : 190;
  const palette = ["255,168,228", "255,255,255", "255,84,188", "196,176,255"];
  const particles: Particle[] = [];
  const originX = options.originX * width;
  const originY = options.originY * height;
  const maxDist = Math.hypot(width, height) || 1;
  for (let i = 0; i < count; i += 1) {
    const x = Math.random() * width;
    const y = Math.random() * height;
    const dist = Math.hypot(x - originX, y - originY) / maxDist;
    particles.push({
      x,
      y,
      size: 1.2 + Math.random() * 1.8,
      color: palette[Math.floor(Math.random() * palette.length)],
      delay: options.mode === "suck" ? 0.04 + dist * 0.36 + Math.random() * 0.06 : Math.random() * 0.16,
      wobble: (Math.random() - 0.5) * 26,
      brightness: 0.5 + Math.random() * 0.5,
    });
  }
  return particles;
}

export function createTrailerParticles(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  let width = 0;
  let height = 0;
  let dpr = 1;
  let raf = 0;
  let active: ActiveRun | null = null;

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, Math.round(rect.width));
    height = Math.max(1, Math.round(rect.height));
    dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    const pixelW = Math.round(width * dpr);
    const pixelH = Math.round(height * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }
  };

  const stop = () => {
    active = null;
    if (raf) {
      window.cancelAnimationFrame(raf);
      raf = 0;
    }
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  const frame = (now: number) => {
    if (!ctx || !active) {
      raf = 0;
      return;
    }
    const t = Math.max(0, Math.min(1, (now - active.start) / active.duration));
    const ox = active.originX * width;
    const oy = active.originY * height;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = "lighter";

    for (let i = 0; i < active.particles.length; i += 1) {
      const p = active.particles[i];
      let local = (t - p.delay) / (1 - p.delay);
      if (local <= 0) continue;
      if (local > 1) local = 1;

      let x: number;
      let y: number;
      let scale: number;
      let alpha: number;

      if (active.mode === "suck") {
        const e = Math.pow(local, 2.1);
        x = p.x + (ox - p.x) * e + Math.sin(local * Math.PI) * p.wobble;
        y = p.y + (oy - p.y) * e;
        scale = 1 - local * 0.72;
        alpha = p.brightness * Math.min(1, local * 7);
        if (local > 0.82) alpha *= Math.max(0, 1 - (local - 0.82) / 0.18);
      } else {
        // Fly out of the beam, settle into the picture's shape, then let the
        // real image take over as the motes fade.
        const arrive = 0.7;
        const raw = (t - p.delay) / Math.max(0.05, arrive - p.delay);
        const local = Math.max(0, Math.min(1, raw));
        const inv = 1 - local;
        const e = 1 - inv * inv * inv;
        x = ox + (p.x - ox) * e + Math.sin(local * Math.PI) * p.wobble;
        y = oy + (p.y - oy) * e;
        scale = 0.18 + e * 0.82;
        const tail = t > 0.78 ? Math.max(0, 1 - (t - 0.78) / 0.2) : 1;
        alpha = p.brightness * Math.min(1, local * 5) * tail;
      }

      if (alpha <= 0.012 || scale <= 0.05) continue;
      const radius = Math.max(0.5, p.size * scale);
      ctx.fillStyle = `rgba(${p.color},${(alpha * 0.82).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      if (radius > 1.4) {
        ctx.fillStyle = `rgba(${p.color},${(alpha * 0.16).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, radius * 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (t >= 1) {
      active = null;
      ctx.clearRect(0, 0, width, height);
      raf = 0;
      return;
    }
    raf = window.requestAnimationFrame(frame);
  };

  const play = (options: TrailerParticleOptions) => {
    if (!ctx) return;
    stop();
    resize();
    if (width <= 1 || height <= 1) return;
    let particles = options.image ? sampleImage(options.image, width, height, options) : [];
    if (particles.length < 24) particles = fallbackParticles(width, height, options);
    active = {
      mode: options.mode,
      duration: Math.max(250, options.duration),
      particles,
      originX: options.originX,
      originY: options.originY,
      start: performance.now(),
    };
    raf = window.requestAnimationFrame(frame);
  };

  return { resize, play, stop };
}
