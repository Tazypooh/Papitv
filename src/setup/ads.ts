// Monetization slots. Everything is configured at runtime in public/config.js
// (window.__CONFIG__.VITE_ADS), so ad codes and partner links can be swapped
// without touching the app code.

export type AdSlotName = "home-top" | "home-feed" | "title-bottom";

export interface AdSponsor {
  /** Small label above the title, e.g. "Sponsored · BC.Game". Defaults to "Sponsored". */
  brand?: string;
  title: string;
  subtitle?: string;
  image?: string;
  href: string;
}

export interface AdSlotConfig {
  /** The ad network's own code, scripts included. Runs inside its own frame. */
  html?: string;
  /** Height of the ad frame in px. Defaults to 90. */
  height?: number;
  /** A partner/affiliate card instead of an ad tag. */
  sponsor?: AdSponsor;
}

export interface AdPassConfig {
  /** Hours of ad-free access earned by completing the ads. */
  hours: number;
  /** How many rewarded ads have to be completed. */
  views: number;
  /** How long one rewarded ad is shown, in seconds. */
  seconds: number;
  /** The rewarded ad code (optional: without it the pass still works). */
  html?: string;
}

export interface AdsConfig {
  enabled: boolean;
  slots: Partial<Record<AdSlotName, AdSlotConfig>>;
  pass: AdPassConfig;
}

let cachedConfig: AdsConfig | null = null;

function readPass(value: unknown): AdPassConfig {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const number = (input: unknown, fallback: number, min: number) => {
    const parsed = typeof input === "number" ? input : typeof input === "string" ? Number(input) : NaN;
    return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
  };
  return {
    hours: number(raw.hours, 24, 1),
    views: Math.round(number(raw.views, 10, 1)),
    seconds: Math.round(number(raw.seconds, 15, 1)),
    html: typeof raw.html === "string" && raw.html.trim() ? raw.html : undefined,
  };
}

function readConfig(): AdsConfig {
  const empty: AdsConfig = { enabled: false, slots: {}, pass: readPass(null) };
  if (typeof window === "undefined") return empty;
  let value: unknown = (window as unknown as { __CONFIG__?: { VITE_ADS?: unknown } }).__CONFIG__?.VITE_ADS;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  if (!value || typeof value !== "object") return empty;
  const raw = value as { enabled?: unknown; slots?: unknown; pass?: unknown };
  const slots = (raw.slots && typeof raw.slots === "object" ? raw.slots : {}) as Partial<Record<AdSlotName, AdSlotConfig>>;
  const pass = readPass(raw.pass);
  const hasContent = Object.values(slots).some((slot) => slot && (slot.html || slot.sponsor));
  return { enabled: raw.enabled !== false && (hasContent || Boolean(pass.html)), slots, pass };
}

export function adsConfig(): AdsConfig {
  if (!cachedConfig) cachedConfig = readConfig();
  return cachedConfig;
}

export function slotConfig(name: AdSlotName): AdSlotConfig | null {
  const config = adsConfig();
  if (!config.enabled) return null;
  const slot = config.slots[name];
  if (!slot || (!slot.html && !slot.sponsor)) return null;
  return slot;
}
