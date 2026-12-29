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

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

async function fetchImageBlob(url: string): Promise<Blob | null> {
  // The stills have to be readable pixel by pixel to turn them into motes, so
  // fetch them as blobs (a plain cross-origin image taints the canvas).
  try {
    const response = await fetch(url, { mode: "cors", credentials: "omit" });
    if (response.ok) return await response.blob();
  } catch {
    // fall through to the app's own proxy
  }
  try {
    const response = await fetch(`/proxy?destination=${encodeURIComponent(url)}`, { mode: "cors" });
    if (response.ok) return await response.blob();
  } catch {
    // nothing we can do
  }
  return null;
}

/** Loads a still for sampling, keeping it around for the next time it is shown. */
export function loadParticleImage(url: string | undefined): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  const cached = imageCache.get(url);
  if (cached) return cached;
  const promise = (async () => {
    const blob = await fetchImageBlob(url);
    if (!blob) return null;
    const objectUrl = URL.createObjectURL(blob);
    try {
      return await loadImageElement(objectUrl);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  })();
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

  const cols = width < 700 ? 32 : 60;
  const rows = Math.max(10, Math.min(52, Math.round(cols * (height / width))));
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

  // Same soft-edged spotlight as the stage's CSS mask, so the joined-up motes
  // fade out exactly where the real picture does (and no CSS mask is needed on
  // the canvas, which keeps it cheap to paint every frame).
  const desktop = width >= 1024;
  const mask = desktop ? { cx: 0.5, cy: 0.7, rx: 0.56, ry: 0.7, stop: 0.52 } : { cx: 0.5, cy: 0.35, rx: 0.6, ry: 0.85, stop: 0.48 };
  const maskAlpha = (px: number, py: number) => {
    const dx = (px / width - mask.cx) / mask.rx;
    const dy = (py / height - mask.cy) / mask.ry;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d <= mask.stop) return 1;
    if (d >= 1) return 0;
    return 1 - (d - mask.stop) / (1 - mask.stop);
  };

  // Keep the mote count in a band that is dense enough to read as the picture
  // but light enough to paint at 60fps on a phone.
  const target = width < 700 ? 520 : 640;
  const skip = Math.min(0.55, Math.max(0, 1 - target / (cols * rows)));

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const i = (row * cols + col) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a < 40) continue;
      const lum = 0.3 * r + 0.6 * g + 0.15 * b;
      if (lum < 8) continue;
      if (Math.random() < skip) continue;

      // Sit close to the grid cell centre so the joined-up motes read as the
      // picture once they settle.
      const x = (col + 0.5) * cellW + (Math.random() - 0.5) * cellW * 0.28;
      const y = (row + 0.5) * cellH + (Math.random() - 0.5) * cellH * 0.28;
      const edge = maskAlpha(x, y);
      if (edge < 0.06) continue;
      const dist = Math.hypot(x - originX, y - originY) / maxDist;
      const delay = options.mode === "suck" ? 0.04 + dist * 0.36 + Math.random() * 0.06 : Math.random() * 0.1;
      const lift = 0.98 + Math.random() * 0.3;

      particles.push({
        x,
        y,
        size: Math.max(0.8, Math.min(cellW, cellH) * (0.3 + Math.random() * 0.16)),
        color: `rgb(${Math.min(255, Math.round(r * lift))},${Math.min(255, Math.round(g * lift))},${Math.min(255, Math.round(b * lift))})`,
        delay,
        wobble: (Math.random() - 0.5) * (options.mode === "suck" ? 24 : 12),
        brightness: Math.min(1, 0.34 + (lum / 190) * 0.66) * edge,
      });
    }
  }
  return particles;
}

function fallbackParticles(width: number, height: number, options: TrailerParticleOptions): Particle[] {
  const count = width < 700 ? 100 : 190;
  const palette = ["rgb(255,168,228)", "rgb(255,255,255)", "rgb(255,84,188)", "rgb(196,176,255)"];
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
      delay: options.mode === "suck" ? 0.04 + dist * 0.36 + Math.random() * 0.06 : Math.random() * 0.1,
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
    dpr = Math.min(1.5, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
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
    // Once the motes have all landed they sit still for a beat: keep the last
    // frame on screen and do no drawing at all until the hand-off starts.
    if (active.mode === "project" && t > 0.47 && t <= 0.58) {
      raf = window.requestAnimationFrame(frame);
      return;
    }
    const ox = active.originX * width;
    const oy = active.originY * height;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = "source-over";

    for (let i = 0; i < active.particles.length; i += 1) {
      const p = active.particles[i];

      let x: number;
      let y: number;
      let scale: number;
      let alpha: number;

      if (active.mode === "suck") {
        let local = (t - p.delay) / (1 - p.delay);
        if (local <= 0) continue;
        if (local > 1) local = 1;
        const e = Math.pow(local, 2.1);
        x = p.x + (ox - p.x) * e + Math.sin(local * Math.PI) * p.wobble;
        y = p.y + (oy - p.y) * e;
        scale = 1 - local * 0.72;
        alpha = p.brightness * Math.min(1, local * 7);
        if (local > 0.82) alpha *= Math.max(0, 1 - (local - 0.82) / 0.18);
      } else {
        // Motes fly out of the beam and lock into the picture's grid. They hold
        // there as a dotted version of the image for a moment, then melt into
        // the real picture as it fades in underneath.
        const arrive = 0.46;
        const raw = (t - p.delay) / Math.max(0.05, arrive - p.delay);
        const local = Math.max(0, Math.min(1, raw));
        const inv = 1 - local;
        const e = 1 - inv * inv * inv;
        x = ox + (p.x - ox) * e + Math.sin(local * Math.PI) * p.wobble;
        y = oy + (p.y - oy) * e;
        scale = 0.18 + e * 0.82;
        const fadeStart = 0.58;
        const tail = t > fadeStart ? Math.max(0, 1 - (t - fadeStart) / (1 - fadeStart)) : 1;
        alpha = p.brightness * Math.min(1, local * 5) * tail;
      }

      if (alpha <= 0.012 || scale <= 0.05) continue;
      const radius = Math.max(0.5, p.size * scale);
      ctx.globalAlpha = Math.min(1, alpha * 0.94);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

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
