import type { ScrapeMedia, Stream } from "@movie-web/providers";

import { mwFetch, singularProxiedFetch } from "@/backend/helpers/fetch";
import { getProxyUrls } from "@/utils/proxyUrls";

type ProviderCaptions = Stream["captions"];
type ProviderCaption = NonNullable<ProviderCaptions>[number] & { label?: string };

const subtitleIndex = "https://opensubtitles-v3.strem.io";
const legacySubtitleIndex = "https://rest.opensubtitles.org";
const maxFallbackCaptions = 5;
const subtitleLookupTimeoutMs = 8000;
const captionCacheTtlMs = 15 * 60 * 1000;
const englishSubtitleLanguages = new Set(["eng", "en", "english"]);

type SubtitleCandidate = {
  id?: string;
  url: string;
  index: number;
  source: "stremio" | "rest";
  quality: number;
  label?: string;
};

type LegacySubtitle = {
  caption: ProviderCaption;
  id?: string;
  index: number;
  quality: number;
  label?: string;
};

export function isEnglishSubtitleLanguage(language: unknown): boolean {
  if (typeof language !== "string") return false;
  const normalized = language.trim().toLowerCase().replace(/_/g, "-");
  return englishSubtitleLanguages.has(normalized) || normalized.startsWith("en-") || normalized.startsWith("eng-");
}

function imdbDigits(media: ScrapeMedia): string | null {
  const raw = media.imdbId?.trim();
  if (!raw) return null;
  const digits = raw.replace(/^tt/i, "");
  if (!/^\d+$/.test(digits)) return null;
  return digits;
}

/**
 * Builds the OpenSubtitles (Stremio addon) index for a title. It is keyless and
 * returns every subtitle it knows about, so it keeps working when a scraper
 * returns a stream without its own captions.
 */
export function subtitleIndexUrl(media: ScrapeMedia): string | null {
  const digits = imdbDigits(media);
  if (!digits) return null;

  const imdbId = `tt${digits}`;
  if (media.type === "show") {
    return `${subtitleIndex}/subtitles/series/${imdbId}:${media.season.number}:${media.episode.number}.json`;
  }
  return `${subtitleIndex}/subtitles/movie/${imdbId}.json`;
}

/** The legacy OpenSubtitles REST search; keyless, and full of anime fan subtitles the Stremio index misses. */
export function legacySubtitleSearchUrl(media: ScrapeMedia): string | null {
  const digits = imdbDigits(media);
  if (!digits) return null;

  if (media.type === "show") {
    return `${legacySubtitleIndex}/search/episode-${media.episode.number}/imdbid-${digits}/season-${media.season.number}/sublanguageid-eng`;
  }
  return `${legacySubtitleIndex}/search/imdbid-${digits}/sublanguageid-eng`;
}

function captionTypeFor(url: string): "srt" | "vtt" {
  return url.split("?")[0].toLowerCase().endsWith(".vtt") ? "vtt" : "srt";
}

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readNumber(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function shortLabel(value: string, max = 18): string {
  const trimmed = value.replace(/[[\]]/g, "").trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function subtitleLabel(parts: { rating: number; votes: number; group: string; format: string }): string | undefined {
  const chunks: string[] = [];
  if (parts.group) chunks.push(shortLabel(parts.group));
  else if (parts.format) chunks.push(shortLabel(parts.format));
  if (parts.rating > 0 && parts.votes > 0) chunks.push(`${parts.rating.toFixed(1)}★`);
  return chunks.length > 0 ? chunks.join(" · ") : undefined;
}

/**
 * OpenSubtitles' own relevance score already folds in downloads and votes;
 * the rating, trust flag, encoding and "bad" flag refine it so the most
 * reliable subtitle is picked first.
 */
function legacySubtitleQuality(subtitle: Record<string, unknown>): number {
  const score = readNumber(subtitle.Score);
  const rating = readNumber(subtitle.SubRating);
  const votes = readNumber(subtitle.SubSumVotes);
  const downloads = readNumber(subtitle.SubDownloadsCnt);
  const encoding = readText(subtitle.SubEncoding).toUpperCase();
  let quality = score * 10;
  quality += Math.log10(downloads + 1) * 4;
  if (votes > 0 && rating > 0) quality += (rating / 10) * Math.min(votes, 20) * 1.5;
  if (readText(subtitle.SubFromTrusted) === "1") quality += 3;
  if (encoding === "UTF-8") quality += 2;
  else if (encoding && encoding !== "ASCII") quality -= 1;
  if (readText(subtitle.SubBad) === "1") quality -= 100;
  if (readText(subtitle.SubAutoTranslation) === "1") quality -= 6;
  if (readText(subtitle.SubFormat).toLowerCase() === "srt") quality += 1;
  return quality;
}

function readLegacySubtitle(entry: unknown, index: number): LegacySubtitle | null {
  if (!entry || typeof entry !== "object") return null;
  const subtitle = entry as Record<string, unknown>;
  const url = readText(subtitle.SubDownloadLink);
  if (!url) return null;
  if (!isEnglishSubtitleLanguage(subtitle.SubLanguageID)) return null;
  return {
    id: readText(subtitle.IDSubtitle) || undefined,
    index,
    quality: legacySubtitleQuality(subtitle),
    label: subtitleLabel({
      rating: readNumber(subtitle.SubRating),
      votes: readNumber(subtitle.SubSumVotes),
      group: readText(subtitle.InfoReleaseGroup),
      format: readText(subtitle.InfoFormat),
    }),
    caption: {
      id: `opensubtitles-rest-${index}`,
      type: "srt",
      url,
      language: "en",
      hasCorsRestrictions: true,
      opensubtitles: true,
    } as ProviderCaption,
  };
}

function readStremioSubtitle(entry: unknown, index: number): SubtitleCandidate | null {
  if (!entry || typeof entry !== "object") return null;
  const subtitle = entry as Record<string, unknown>;
  const url = readText(subtitle.url);
  if (!url) return null;
  if (!isEnglishSubtitleLanguage(subtitle.lang)) return null;
  const encoding = readText(subtitle.SubEncoding).toUpperCase();
  const format = readText(subtitle.releaseFormat);
  const group = readText(subtitle.releaseGroup);
  let quality = 30;
  if (encoding === "UTF-8") quality += 4;
  else if (encoding === "ASCII") quality += 3;
  else if (encoding) quality += 1;
  if (format) quality += 3;
  if (group) quality += 1;
  if (readText(subtitle.movieReleaseName)) quality += 1;
  if (readText(subtitle.subtitleFileName)) quality += 1;
  return {
    id: readText(subtitle.id) || undefined,
    url,
    index,
    source: "stremio",
    quality,
    label: subtitleLabel({ rating: 0, votes: 0, group, format }),
  };
}

/**
 * Merges both OpenSubtitles indexes and keeps only the highest rated English
 * subtitles. The Stremio index and the legacy REST index share OpenSubtitles
 * IDs, so a Stremio entry inherits the legacy rating/downloads for its entry
 * while using the direct download that needs no gzip decoding.
 */
function rankSubtitleCandidates(stremioPayload: unknown, legacyPayload: unknown): ProviderCaptions {
  const legacySubtitles: LegacySubtitle[] = [];
  const legacyById = new Map<string, LegacySubtitle>();
  if (Array.isArray(legacyPayload)) {
    legacyPayload.forEach((entry, index) => {
      const parsed = readLegacySubtitle(entry, index);
      if (!parsed) return;
      legacySubtitles.push(parsed);
      if (parsed.id && !legacyById.has(parsed.id)) legacyById.set(parsed.id, parsed);
    });
  }

  const candidates: SubtitleCandidate[] = [];
  const seenUrls = new Set<string>();
  const seenIds = new Set<string>();
  const stremioSubtitles = (stremioPayload as { subtitles?: unknown } | null | undefined)?.subtitles;
  if (Array.isArray(stremioSubtitles)) {
    stremioSubtitles.forEach((entry, index) => {
      const parsed = readStremioSubtitle(entry, index);
      if (!parsed) return;
      if (seenUrls.has(parsed.url)) return;
      if (parsed.id && seenIds.has(parsed.id)) return;
      seenUrls.add(parsed.url);
      if (parsed.id) seenIds.add(parsed.id);
      const legacy = parsed.id ? legacyById.get(parsed.id) : undefined;
      if (legacy) {
        candidates.push({ ...parsed, quality: legacy.quality, label: legacy.label ?? parsed.label });
        return;
      }
      candidates.push(parsed);
    });
  }

  legacySubtitles.forEach((entry) => {
    if (entry.id && seenIds.has(entry.id)) return;
    if (seenUrls.has(entry.caption.url)) return;
    if (entry.id) seenIds.add(entry.id);
    seenUrls.add(entry.caption.url);
    candidates.push({
      id: entry.id,
      url: entry.caption.url,
      index: entry.index,
      source: "rest",
      quality: entry.quality,
      label: entry.label,
    });
  });

  candidates.sort((a, b) => {
    if (Math.abs(b.quality - a.quality) > 1e-6) return b.quality - a.quality;
    if (a.source !== b.source) return a.source === "rest" ? -1 : 1;
    return a.index - b.index;
  });

  const captions: ProviderCaptions = [];
  const usedUrls = new Set<string>();
  for (const candidate of candidates) {
    if (usedUrls.has(candidate.url)) continue;
    usedUrls.add(candidate.url);
    captions.push({
      id: candidate.source === "stremio" ? `opensubtitles-${candidate.index}` : `opensubtitles-rest-${candidate.index}`,
      type: captionTypeFor(candidate.url),
      url: candidate.url,
      language: "en",
      hasCorsRestrictions: true,
      opensubtitles: true,
      label: candidate.label,
    } as ProviderCaption);
    if (captions.length >= maxFallbackCaptions) break;
  }
  return captions;
}

export function parseSubtitleIndex(payload: unknown): ProviderCaptions {
  return rankSubtitleCandidates(payload, null);
}

export function parseLegacySubtitleIndex(payload: unknown): ProviderCaptions {
  return rankSubtitleCandidates(null, payload);
}

/** The indexes are keyless; try every configured proxy in turn so one slow or blocked route is not fatal. */
async function fetchSubtitleIndex(url: string): Promise<unknown> {
  const proxyUrls = getProxyUrls();
  let lastError: unknown;
  for (const proxyUrl of proxyUrls) {
    try {
      return await singularProxiedFetch<unknown>(proxyUrl, url, {
        responseType: "json",
        retry: 0,
        timeout: subtitleLookupTimeoutMs,
      });
    } catch (error) {
      lastError = error;
    }
  }
  if (proxyUrls.length === 0) {
    return await mwFetch<unknown>(url, { responseType: "json", retry: 0, timeout: subtitleLookupTimeoutMs });
  }
  throw lastError ?? new Error("No subtitle proxy available");
}

const captionLookups = new Map<string, { promise: Promise<ProviderCaptions>; expiresAt: number }>();

function captionCacheKey(media: ScrapeMedia): string {
  const base = imdbDigits(media) ?? `${media.tmdbId}:${media.title}`;
  if (media.type === "show") return `${base}:${media.season.number}:${media.episode.number}`;
  return base;
}

async function lookupEnglishCaptions(media: ScrapeMedia): Promise<ProviderCaptions> {
  const stremioUrl = subtitleIndexUrl(media);
  const legacyUrl = legacySubtitleSearchUrl(media);
  if (!stremioUrl && !legacyUrl) return [];

  const [stremioPayload, legacyPayload] = await Promise.all([
    stremioUrl ? fetchSubtitleIndex(stremioUrl).catch(() => null) : Promise.resolve(null),
    legacyUrl ? fetchSubtitleIndex(legacyUrl).catch(() => null) : Promise.resolve(null),
  ]);
  return rankSubtitleCandidates(stremioPayload, legacyPayload);
}

export async function fetchEnglishCaptions(media: ScrapeMedia): Promise<ProviderCaptions> {
  const key = captionCacheKey(media);
  const cached = captionLookups.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;

  const promise = lookupEnglishCaptions(media).catch(() => []);
  captionLookups.set(key, { promise, expiresAt: Date.now() + captionCacheTtlMs });
  return promise;
}

/**
 * Streams from several scrapers come without captions. Fill them in so the
 * subtitles menu is never empty for a title that has English subtitles.
 */
export async function withEnglishCaptions(stream: Stream, media: ScrapeMedia): Promise<Stream> {
  if (stream.captions?.some((caption) => isEnglishSubtitleLanguage(caption.language))) return stream;

  const captions = await fetchEnglishCaptions(media);
  if (captions.length === 0) return stream;
  return { ...stream, captions };
}
