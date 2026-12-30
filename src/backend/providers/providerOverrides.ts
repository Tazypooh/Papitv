import { flags, getBuiltinEmbeds, getBuiltinSources, NotFoundError } from "@movie-web/providers";
import type { SourcererOutput, Stream } from "@movie-web/providers";

import { isEnglishSubtitleLanguage } from "@/backend/providers/subtitles";
import { makeProxyUrl, runtimeOrigin } from "@/backend/providers/proxyUrl";
import { getScoutedSources } from "@/backend/providers/sourceScout";
import { makeExtraSources } from "@/backend/providers/extraSources";
import { sourcePriorityScore } from "@/backend/providers/sourceHealth";

type BuiltinSource = ReturnType<typeof getBuiltinSources>[number];
type BuiltinEmbed = ReturnType<typeof getBuiltinEmbeds>[number];
type MovieScrapeContext = Parameters<NonNullable<BuiltinSource["scrapeMovie"]>>[0];
type ShowScrapeContext = Parameters<NonNullable<BuiltinSource["scrapeShow"]>>[0];
type HindiScrapeContext = MovieScrapeContext | ShowScrapeContext;
type EmbedScrapeContext = Parameters<BuiltinEmbed["scrape"]>[0];
type FileStream = Extract<Stream, { type: "file" }>;

type HindiEmbed = { embedId: string; url: string };
type VidSpeedPageData = { streamTok: string; urlKey?: string; nonce?: string };
type VidSpeedRefreshResponse = { tok?: string; urlKey?: string; nonce?: string };
type VidSpeedSubtitle = { lang?: string; label?: string; url?: string; format?: string };
type VidSpeedStreamResponse = {
  error?: boolean;
  message?: string;
  hls_url?: string;
  mirrors?: string[];
  direct_play?: boolean[];
  subtitles?: VidSpeedSubtitle[];
};
type LookMovieSearchItem = {
  id_show?: number;
  id_movie?: number;
  tmdb_id?: number;
  tmdb_prefix?: number;
  imdb_id?: string;
  title?: string;
  year?: number;
};
type LookMovieSearchResponse = { items?: LookMovieSearchItem[] };
type LookMovieShowResponse = { episodes?: Array<{ id: number; season: number; episode: number }> };
type LookMovieSubtitle = { id?: string | number; url?: string; language?: string };
type LookMovieVideoResponse = { streams?: Record<string, string>; subtitles?: LookMovieSubtitle[] };
type VumetoSubtitle = { label?: string; lang?: string; url?: string };
type VumetoResolveSource = {
  directUrl?: string;
  label?: string;
  language?: string;
  quality?: string;
  subtitles?: VumetoSubtitle[];
  type?: string;
  url?: string;
};
type VumetoResolveResponse = { error?: string; sources?: VumetoResolveSource[]; pendingProviders?: string[] };
type VumetoSourceConfig = { id: string; name: string; provider: string; rank: number; mediaTypes: Array<"movie" | "show">; embedsOnly?: boolean };
type AniEmbedSource = { quality?: string; type?: string; url?: string };
type AniEmbedSourcesResponse = { headers?: Record<string, string>; sources?: AniEmbedSource[] };
type VidRiftOrionStream = { url?: string; type?: string; name?: string; label?: string; direct?: boolean };
type VidRiftBootMeta = {
  playbackToken?: string;
  hint?: string;
  off?: string[];
  bigbangUrl?: string;
  bigbangFallback?: string;
  selfhostUrl?: string;
  evionUrl?: string;
  vexonUrl?: string;
  orionStreams?: VidRiftOrionStream[];
};
type VidRiftBootResponse = { meta?: VidRiftBootMeta };
type VidRiftStream = { label?: string; name?: string; type?: string; url?: string };
type VidRiftSourceResponse = { streams?: VidRiftStream[] };
type EncDecResponse<T> = { status?: number; result?: T };
type VidLinkCaption = { url?: string; language?: string; type?: string };
type VidLinkQuality = { type?: string; url?: string; headers?: Record<string, string> };
type VidLinkStreamData = {
  deliveryType?: string;
  type?: string;
  playlist?: string;
  playlistHeaders?: Record<string, string>;
  captions?: VidLinkCaption[];
  qualities?: Record<string, VidLinkQuality>;
};
type VidLinkResponse = { sourceId?: string; stream?: VidLinkStreamData };
type MeowTvTicketResponse = { ticket?: string };
type MeowTvStreamResult = { url?: string; language?: string };
type CinejoyServer = { name?: string; status?: string };
type CinejoyServersResponse = { servers?: CinejoyServer[] };
type CinejoyPlaylistEntry = { type?: string; playlist?: string };
type CinejoyPayload = { data?: { stream?: CinejoyPlaylistEntry[] } };
type VidzeeStreamResponse = { language?: string; url?: string; headers?: Record<string, string> };
type VidFastEncryptResponse = { status?: number; result?: { servers?: string; stream?: string; token?: string } };
type VidFastDecryptResponse<T> = { result?: T };
type VidFastServer = { name?: string; data?: string };
type VidFastStream = { url?: string; quality?: string; label?: string };

const hindiEmbedIds = new Set(["hindiscrape-english", "hindiscrape-hindi", "hindiscrape-tamil", "hindiscrape-telugu", "hindiscrape-bengali"]);
const vidSpeedOrigin = "https://ww1.vidspeed.sbs";
const vidSpeedApiBase = `${vidSpeedOrigin}/wp-json/fstream/v1`;
const lookMovieBase = "https://lmscript.xyz";
const hindiScrapeBase = "https://hindiscrape.whvx.net";
const lookMovieStreamOrder = ["1080p", "720p", "480p", "360p", "auto"];
// Mirrors the Vumeto players that actually answer; Astra (stream-library) was
// retired after it kept failing, and VidFast replaces its slot.
const vumetoPlayerOrigin = "https://player.vumeto.live";
const vumetoSourceConfigs: VumetoSourceConfig[] = [
  { id: "uwu", name: "Kumo", provider: "uwu", rank: 646, mediaTypes: ["movie", "show"] },
  { id: "streamm4u", name: "Flux", provider: "streamm4u", rank: 644, mediaTypes: ["movie", "show"] },
  { id: "vidy-miami", name: "Vega", provider: "vidy-miami", rank: 643, mediaTypes: ["movie", "show"] },
  { id: "moviebox-0930", name: "Orion", provider: "moviebox-0930", rank: 642, mediaTypes: ["movie", "show"] },
];
const retiredVumetoProviders = new Set(["stream-library"]);
// VidFast: per-title encrypted player data, decrypted through enc-dec.app.
const vidFastOrigin = "https://vidfast.pro";
const vidFastEncryptApi = "https://enc-dec.app/api/enc-vidfast";
const vidFastDecryptApi = "https://enc-dec.app/api/dec-vidfast";
const vidFastServers = ["Alpha", "Cobra", "Max", "Oscar", "vEdge", "vFast", "vRapid"];
const vidFastUserAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";
// Zen anime embed (aniembed.se) resolves through the AnimeX source API.
const aniEmbedOrigin = "https://aniembed.se";
const animexOrigin = "https://animex.one";
const animexApiBase = "https://pp.animex.one";
const zenEmbedId = "zen";
const zenEmbedProviders = ["nero", "yuki", "zuna", "sora", "anmx", "uwu", "beep"];
// AniList maps a title to its anime entry when Vumeto's aniembed lookup has
// nothing, so the Zen sources keep working without that middleman.
const aniListEndpoint = "https://graphql.anilist.co";
const aniListSearchQuery =
  "query ($search: String) { Page(perPage: 10) { media(search: $search, type: ANIME) { id title { romaji english } synonyms seasonYear format episodes } } }";
type AniListMedia = {
  id?: number;
  title?: { romaji?: string; english?: string };
  synonyms?: string[];
  seasonYear?: number;
  format?: string;
  episodes?: number;
};
type AniListResponse = { data?: { Page?: { media?: AniListMedia[] } } };
// VidRift (7Movies' embed player): boot token, then per-provider source lookup.
const vidRiftOrigin = "https://embed.vidrift.net";
const vidRiftProviders = ["orion", "vela", "titan", "atlas", "lyra"];
// VidLink's JSON API and the public encryption helper it needs for the TMDB id.
const vidLinkOrigin = "https://vidlink.pro";
const vidLinkApiBase = `${vidLinkOrigin}/api/b`;
const encDecApiBase = "https://enc-dec.app/api";
// MeowTV hands out a one-use ticket per stream lookup; its encrypted reply is
// decrypted through the same helper.
const meowTvOrigin = "https://meowtv.ru";
const meowTvApiBase = "https://api.meowtv.ru";
const meowTvServers = ["english", "dcloud", "acme", "tik", "peak", "febbox"];
const meowTvUserAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";
// Cinejoy (via api.wing.st) takes an encrypted request and answers with an
// encrypted binary payload that the same helper decrypts.
const cinejoyApiBase = "https://api.wing.st";
const cinejoyOrigin = "https://cinejoy.pk";
const cinejoyUserAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";
// Vidzee (Flicky's player) answers per-server HLS URLs from its API.
const vidzeeOrigin = "https://player.vidzee.wtf";
const vidzeeApiBase = "https://core.vidzee.wtf";
const vidzeeServers = ["dcloud", "tik"];

export function normalizeSoaperSeasonHeadings(html: string): string {
  return html.replace(/(<h4\b[^>]*>)([\s\S]*?)(<\/h4>)/gi, (_match: string, opening: string, content: string, closing: string) => {
    const normalizedContent = content.replace(/(season)(?:\s+|&nbsp;|&#160;|&#x0*a0;)+(\d+)/gi, "$1$2");
    return `${opening}${normalizedContent}${closing}`;
  });
}

export function normalizeHindiSourceEmbeds(sources: unknown): HindiEmbed[] {
  if (!Array.isArray(sources)) return [];

  return sources.flatMap((entry): HindiEmbed[] => {
    if (!entry || typeof entry !== "object") return [];
    const stream = entry as { file?: unknown; label?: unknown };
    if (typeof stream.file !== "string" || !stream.file || typeof stream.label !== "string") return [];

    const embedId = `hindiscrape-${stream.label.trim().toLowerCase()}`;
    if (!hindiEmbedIds.has(embedId)) return [];
    return [{ embedId, url: stream.file }];
  });
}

function hexToBytes(hex: string): number[] {
  const bytes: number[] = [];
  for (let index = 0; index + 1 < hex.length; index += 2) {
    const value = Number.parseInt(hex.slice(index, index + 2), 16);
    if (Number.isNaN(value)) return [];
    bytes.push(value);
  }
  return bytes;
}

export function decryptVidSpeedUrl(encrypted: string, urlKey: string): string {
  if (!encrypted) return "";
  if (!encrypted.startsWith("enc:")) return encrypted;

  const key = hexToBytes(urlKey);
  if (key.length === 0) return encrypted.slice(4);

  let base64 = encrypted.slice(4).replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4 !== 0) base64 += "=";
  const raw = atob(base64);
  let result = "";
  for (let index = 0; index < raw.length; index += 1) {
    result += String.fromCharCode(raw.charCodeAt(index) ^ key[index % key.length]);
  }
  return result;
}

function parseJsonResponse<T>(response: T | string): T {
  if (typeof response !== "string") return response;
  try {
    return JSON.parse(response) as T;
  } catch {
    throw new NotFoundError("No streams found");
  }
}

/** Keeps a single slow upstream from holding up a whole source. */
function withUpstreamTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Upstream request timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function loadVidSpeedPage(ctx: HindiScrapeContext, pageUrl: string): Promise<VidSpeedPageData> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const requestUrl = `${pageUrl}?v=${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const response = await withUpstreamTimeout(
        ctx.proxiedFetcher<string>(requestUrl, {
          method: "GET",
          headers: { Referer: `${vidSpeedOrigin}/` },
        }),
        8_000,
      );
      if (typeof response === "string") {
        const streamTok = response.match(/"streamTok":"([^"]+)"/)?.[1];
        if (streamTok) {
          return {
            streamTok,
            urlKey: response.match(/"urlKey":"([^"]+)"/)?.[1],
            nonce: response.match(/"nonce":"([^"]+)"/)?.[1],
          };
        }
      }
    } catch {
      // A dropped request should not use up the remaining attempts unread.
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 250 : 600));
  }

  throw new NotFoundError("No streams found");
}

/** VidSpeed's API occasionally answers with an advert/challenge HTML page or times out; give it another go. */
async function fetchVidSpeedJson<T>(ctx: HindiScrapeContext, url: string, headers?: Record<string, string>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await withUpstreamTimeout(ctx.proxiedFetcher<T | string>(url, { headers }), 8_000);
      if (typeof response === "string") {
        try {
          return JSON.parse(response) as T;
        } catch {
          throw new Error("VidSpeed answered with a non-JSON page");
        }
      }
      if (response && typeof response === "object") return response as T;
      throw new Error("VidSpeed answered with an empty response");
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 300 : 700));
    }
  }
  if (lastError instanceof Error) throw lastError;
  throw new NotFoundError("No streams found");
}

async function scrapeVidSpeed(ctx: HindiScrapeContext) {
  const media = ctx.media;
  const pageUrl = media.type === "show"
    ? `${vidSpeedOrigin}/embed/tv/${media.tmdbId}/${media.season.number}/${media.episode.number}/`
    : `${vidSpeedOrigin}/embed/movie/${media.tmdbId}/`;

  ctx.progress(20);
  const page = await loadVidSpeedPage(ctx, pageUrl);
  const apiHeaders = { Referer: pageUrl, Origin: vidSpeedOrigin };

  ctx.progress(45);
  const refresh = await fetchVidSpeedJson<VidSpeedRefreshResponse>(
    ctx,
    `${vidSpeedApiBase}/tok-refresh?tok=${encodeURIComponent(page.streamTok)}`,
    apiHeaders,
  );
  if (!refresh.tok) throw new NotFoundError("No streams found");

  const streamHeaders: Record<string, string> = { ...apiHeaders };
  const nonce = refresh.nonce ?? page.nonce;
  if (nonce) streamHeaders["X-WP-Nonce"] = nonce;

  ctx.progress(65);
  const streamResponse = await fetchVidSpeedJson<VidSpeedStreamResponse>(
    ctx,
    `${vidSpeedApiBase}/stream?tok=${encodeURIComponent(refresh.tok)}`,
    streamHeaders,
  );
  if (streamResponse.error || !streamResponse.hls_url) {
    const reason = streamResponse.message?.trim().slice(0, 160) || "No streams found";
    throw new NotFoundError(reason);
  }

  const urlKey = refresh.urlKey ?? page.urlKey;
  if (!urlKey) throw new NotFoundError("No streams found");

  ctx.progress(90);
  const streamUrl = decryptVidSpeedUrl(streamResponse.hls_url, urlKey);
  const mirrorUrls = (streamResponse.mirrors ?? [])
    .filter((mirror): mirror is string => typeof mirror === "string" && mirror.length > 0)
    .map((mirror) => decryptVidSpeedUrl(mirror, urlKey))
    .filter((mirror) => /^https?:/i.test(mirror));
  const urls = [streamUrl, ...mirrorUrls].filter((url, index, list) => !!url && list.indexOf(url) === index);
  if (urls.length === 0) throw new NotFoundError("No streams found");

  const proxyHeaders = { referer: pageUrl, origin: vidSpeedOrigin };
  const captions: Stream["captions"] = [];
  const seenSubtitles = new Set<string>();
  for (const subtitle of streamResponse.subtitles ?? []) {
    if (!subtitle || typeof subtitle.url !== "string" || !subtitle.url) continue;
    if (!isEnglishSubtitleLanguage(subtitle.lang) && !isEnglishSubtitleLanguage(subtitle.label)) continue;
    let absoluteUrl: string;
    try {
      absoluteUrl = new URL(subtitle.url, `${vidSpeedOrigin}/`).toString();
    } catch {
      continue;
    }
    if (!/^https?:/i.test(absoluteUrl) || seenSubtitles.has(absoluteUrl)) continue;
    seenSubtitles.add(absoluteUrl);
    captions.push({
      id: `vidspeed-${captions.length}`,
      type: absoluteUrl.split("?")[0].toLowerCase().endsWith(".vtt") ? "vtt" : "srt",
      url: makeProxyUrl(absoluteUrl, proxyHeaders),
      language: "en",
      hasCorsRestrictions: false,
    });
    if (captions.length >= 4) break;
  }

  const streams: Stream[] = urls.map((url, index) => {
    const proxiedUrl = makeProxyUrl(url, proxyHeaders);
    if (streamResponse.direct_play?.[index] === true || /\.(mp4|webm)(\?|$)/i.test(url)) {
      const qualities: FileStream["qualities"] = { unknown: { type: "mp4", url: proxiedUrl } };
      return {
        id: index === 0 ? "primary" : `mirror-${index}`,
        type: "file" as const,
        qualities,
        flags: [flags.CORS_ALLOWED],
        captions,
      };
    }

    return {
      id: index === 0 ? "primary" : `mirror-${index}`,
      type: "hls" as const,
      playlist: makeProxyUrl(url, { ...proxyHeaders, rewrite: "m3u8" }),
      flags: [flags.CORS_ALLOWED],
      captions,
    };
  });

  return { embeds: [], stream: streams };
}

function normalizeTwoEmbedOutput(output: unknown): SourcererOutput {
  if (!output || typeof output !== "object" || Array.isArray(output)) throw new NotFoundError("No streams found");

  const data = output as Record<string, unknown>;
  return {
    ...data,
    stream: Array.isArray(data.stream) ? (data.stream as Stream[]) : undefined,
    embeds: Array.isArray(data.embeds) ? (data.embeds as SourcererOutput["embeds"]) : [],
  } as SourcererOutput;
}

async function scrapeTwoEmbed(ctx: HindiScrapeContext) {
  const media = ctx.media;
  let url = `https://2embed.wafflehacker.io/scrape?id=${media.imdbId}`;
  if (media.type === "show") url += `&s=${media.season.number}&e=${media.episode.number}`;

  ctx.progress(20);
  const response = await ctx.fetcher.full(url);
  if (response.statusCode === 404) throw new NotFoundError("Movie not found");
  ctx.progress(100);

  return normalizeTwoEmbedOutput(response.body);
}

function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function parseLookMovieCaptions(subtitles: unknown): Stream["captions"] {
  if (!Array.isArray(subtitles)) return [];

  const captions: Stream["captions"] = [];
  const seen = new Set<string>();
  for (const entry of subtitles) {
    if (!entry || typeof entry !== "object") continue;
    const subtitle = entry as LookMovieSubtitle;
    if (typeof subtitle.url !== "string" || !subtitle.url) continue;
    if (!isEnglishSubtitleLanguage(subtitle.language)) continue;

    const absoluteUrl = subtitle.url.startsWith("http") ? subtitle.url : `${lookMovieBase}${subtitle.url}`;
    if (seen.has(absoluteUrl)) continue;
    seen.add(absoluteUrl);

    captions.push({
      id: `lookmovie-${subtitle.id ?? captions.length}`,
      type: absoluteUrl.split("?")[0].toLowerCase().endsWith(".vtt") ? "vtt" : "srt",
      url: makeProxyUrl(absoluteUrl, { referer: `${lookMovieBase}/`, origin: lookMovieBase }),
      language: "en",
      hasCorsRestrictions: false,
    });
    if (captions.length >= 4) break;
  }

  return captions;
}

// The base LookMovie source and its per-quality sources scrape the same title at
// the same time; sharing an in-flight request keeps them from quadrupling the
// search and view calls.
const pendingLookMovieRequests = new Map<string, Promise<unknown>>();

/** LookMovie occasionally answers through a busy proxy with an HTML error page; give it a couple more goes. */
async function fetchLookMovieJson<T>(ctx: HindiScrapeContext, url: string): Promise<T> {
  const pending = pendingLookMovieRequests.get(url);
  if (pending) return (await pending) as T;
  const request = (async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await ctx.proxiedFetcher<T | string>(url);
        return parseJsonResponse<T>(response);
      } catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 250 : 600));
      }
    }
    if (lastError instanceof Error) throw lastError;
    throw new NotFoundError("No streams found");
  })();
  pendingLookMovieRequests.set(url, request);
  try {
    return (await request) as T;
  } finally {
    if (pendingLookMovieRequests.get(url) === request) pendingLookMovieRequests.delete(url);
  }
}

const lookMovieManifestProbeMs = 2500;

async function probeLookMovieManifest(ctx: HindiScrapeContext, url: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const probe = ctx.proxiedFetcher<string>(url, { headers: { Referer: `${lookMovieBase}/` } });
    return await Promise.race([
      probe,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), lookMovieManifestProbeMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resolveLookMoviePlaylist(ctx: HindiScrapeContext, streams: Record<string, string>): Promise<string> {
  const candidates = lookMovieStreamOrder.map((quality) => streams[quality]).filter((url): url is string => !!url);
  if (candidates.length === 0) throw new NotFoundError("No video found");

  for (const candidate of candidates) {
    try {
      const manifest = await probeLookMovieManifest(ctx, candidate);
      // A slow shard is not a dead one; play the quality instead of probing every fallback.
      if (manifest === null) return candidate;
      if (typeof manifest === "string" && manifest.includes("#EXTM3U")) return candidate;
    } catch {
      // An expired shard should not stop the other qualities from being tried.
    }
  }

  return candidates[0];
}

function lookMovieSearchQueries(title: string): string[] {
  const queries = [title.trim()];
  const beforeColon = title.split(":")[0].trim();
  if (beforeColon) queries.push(beforeColon);
  const words = title.split(/\s+/).filter(Boolean);
  if (words.length > 3) queries.push(words.slice(0, 3).join(" "));
  return queries.filter((query, index, list) => !!query && list.indexOf(query) === index);
}

function imdbDigits(value?: string | null): string {
  return (value ?? "").replace(/^tt/i, "").replace(/\D+/g, "");
}

async function searchLookMovie(ctx: HindiScrapeContext, searchPath: string, title: string): Promise<LookMovieSearchItem[]> {
  for (const query of lookMovieSearchQueries(title)) {
    const searchUrl = new URL(`${lookMovieBase}${searchPath}`);
    searchUrl.searchParams.set("filters[q]", query);
    const search = await fetchLookMovieJson<LookMovieSearchResponse>(ctx, searchUrl.toString());
    const items = Array.isArray(search?.items) ? search.items : [];
    if (items.length > 0) return items;
  }
  return [];
}

async function scrapeLookMovie(ctx: HindiScrapeContext, onlyQuality?: string) {
  const media = ctx.media;
  const searchPath = media.type === "show" ? "/v1/shows" : "/v1/movies";

  ctx.progress(15);
  const items = await searchLookMovie(ctx, searchPath, media.title);
  const targetTitle = normalizeTitle(media.title);
  const targetImdb = imdbDigits(media.imdbId);
  const candidate =
    items.find((item) => {
      const itemTmdbIds = media.type === "show" ? [item.tmdb_id, item.tmdb_prefix] : [item.tmdb_prefix, item.tmdb_id];
      return itemTmdbIds.some((id) => id != null && String(id).trim() === media.tmdbId.trim());
    }) ??
    (targetImdb
      ? items.find((item) => imdbDigits(item.imdb_id) === targetImdb)
      : undefined) ??
    items.find(
      (item) => normalizeTitle(item.title ?? "") === targetTitle && (!item.year || Number(item.year) === media.releaseYear),
    );
  if (!candidate) throw new NotFoundError("Media not found");

  let videoId: number | undefined;
  if (media.type === "show") {
    if (candidate.id_show == null) throw new NotFoundError("Not found");
    ctx.progress(35);
    const showUrl = new URL(`${lookMovieBase}/v1/shows`);
    showUrl.searchParams.set("expand", "episodes");
    showUrl.searchParams.set("id", String(candidate.id_show));
    const show = await fetchLookMovieJson<LookMovieShowResponse>(ctx, showUrl.toString());
    const episode = show?.episodes?.find(
      (entry) => Number(entry.season) === media.season.number && Number(entry.episode) === media.episode.number,
    );
    if (!episode) throw new NotFoundError("Not found");
    videoId = episode.id;
  } else {
    videoId = candidate.id_movie;
  }
  if (videoId == null) throw new NotFoundError("Not found");

  const viewPath = media.type === "show" ? "/v1/episodes/view" : "/v1/movies/view";
  ctx.progress(55);
  const videoUrl = new URL(`${lookMovieBase}${viewPath}`);
  videoUrl.searchParams.set("expand", "streams,subtitles");
  videoUrl.searchParams.set("id", String(videoId));
  const video = await fetchLookMovieJson<LookMovieVideoResponse>(ctx, videoUrl.toString());
  const streams = video?.streams ?? {};
  const captions = parseLookMovieCaptions(video?.subtitles);

  if (onlyQuality) {
    const directUrl = streams[onlyQuality];
    if (!directUrl) throw new NotFoundError("No streams found");
    ctx.progress(85);
    return {
      embeds: [],
      stream: [
        {
          id: "primary",
          type: "hls",
          playlist: makeProxyUrl(directUrl, { rewrite: "m3u8" }),
          flags: [flags.CORS_ALLOWED],
          captions,
          audioLanguage: "en",
        } as Stream & { audioLanguage: string },
      ],
    };
  }

  const streamUrl = await resolveLookMoviePlaylist(ctx, streams);

  ctx.progress(85);
  const urls = [...new Set([streamUrl, ...lookMovieStreamOrder.map((quality) => streams[quality]).filter(Boolean)])];
  // Keep lower qualities as distinct backups if a valid manifest points to
  // missing video fragments. The player checks the fragments before use.
  return {
    embeds: [],
    stream: urls.map((playlist, index): Stream & { audioLanguage: string } => ({
      id: index === 0 ? "primary" : `mirror-${index}`,
      type: "hls",
      // Use the same URL for checking and playing, including relative fragments.
      playlist: makeProxyUrl(playlist, { rewrite: "m3u8" }),
      flags: [flags.CORS_ALLOWED],
      captions,
      audioLanguage: "en",
    })),
  };
}

async function scrapeHindiSource(ctx: HindiScrapeContext) {
  const media = ctx.media;
  const endpoint = media.type === "show"
    ? `/tv/${media.tmdbId}/${media.season.number.toString()}/${media.episode.number.toString()}`
    : `/movie/${media.tmdbId}`;

  ctx.progress(25);
  const playerPage = await ctx.proxiedFetcher<unknown>(endpoint, { baseUrl: hindiScrapeBase });
  const sources = playerPage && typeof playerPage === "object" ? (playerPage as { sources?: unknown }).sources : undefined;
  const embeds = normalizeHindiSourceEmbeds(sources).filter((embed) => embed.embedId === "hindiscrape-english");
  if (embeds.length === 0) throw new NotFoundError("No streams found");

  ctx.progress(90);
  return { embeds };
}

export function extractVumetoSession(html: string): string | null {
  const tag = html.match(/<meta\b[^>]*name=["']vumeto-session["'][^>]*>/i)?.[0];
  if (!tag) return null;
  const content = tag.match(/\bcontent=["']([^"']+)["']/i)?.[1];
  return content ?? null;
}

function vumetoEmbedPath(media: HindiScrapeContext["media"]): string {
  const tmdbId = encodeURIComponent(media.tmdbId);
  if (media.type === "show") {
    return `/embed/tv/${tmdbId}/${media.season.number}/${media.episode.number}`;
  }
  return `/embed/movie/${tmdbId}`;
}

export function normalizeVumetoSubtitles(subtitles: VumetoSubtitle[] | undefined, proxyHeaders: Record<string, string>): Stream["captions"] {
  if (!Array.isArray(subtitles)) return [];

  const captions: Stream["captions"] = [];
  const seen = new Set<string>();
  subtitles.forEach((subtitle) => {
    if (!subtitle || typeof subtitle.url !== "string" || !subtitle.url) return;
    const language = typeof subtitle.lang === "string" ? subtitle.lang.trim().toLowerCase() : "";
    if (!language) return;

    let url: string;
    try {
      url = new URL(subtitle.url, `${vumetoPlayerOrigin}/`).toString();
    } catch {
      return;
    }
    if (!/^https?:/i.test(url) || seen.has(url)) return;
    seen.add(url);

    captions.push({
      id: `vumeto-${language}-${captions.length}`,
      type: /\.vtt(?:\?|$)/i.test(url) ? "vtt" : "srt",
      url: makeProxyUrl(url, proxyHeaders),
      language,
      hasCorsRestrictions: false,
    });
  });

  return captions;
}

function englishAudioFirst<T extends { language?: string }>(entries: T[]): T[] {
  const rank = (entry: T) => {
    const language = (entry.language ?? "").toLowerCase();
    if (/english|\beng\b|\ben\b/.test(language)) return 0;
    if (/original/.test(language)) return 1;
    return 2;
  };
  return [...entries].sort((a, b) => rank(a) - rank(b));
}

export function buildVumetoStreams(response: VumetoResolveResponse, proxyHeaders: Record<string, string>): Stream[] {
  if (!Array.isArray(response?.sources)) return [];

  const streams: Stream[] = [];
  englishAudioFirst(response.sources).forEach((source) => {
    if (!source || typeof source !== "object") return;
    const rawUrl = typeof source.url === "string" && source.url ? source.url : source.directUrl;
    if (typeof rawUrl !== "string" || !rawUrl) return;

    let absoluteUrl: string;
    try {
      absoluteUrl = new URL(rawUrl, `${vumetoPlayerOrigin}/`).toString();
    } catch {
      return;
    }
    if (!/^https?:/i.test(absoluteUrl)) return;

    const captions = normalizeVumetoSubtitles(source.subtitles, proxyHeaders);
    const isHls = /mpegurl/i.test(source.type ?? "") || /\.m3u8(?:\?|$)/i.test(absoluteUrl);
    const id = streams.length === 0 ? "primary" : `mirror-${streams.length}`;
    // Everything goes through our own proxy: Vumeto's media host does not send
    // CORS headers (hls.js needs them) and can be unreachable straight from a
    // phone, while the proxy can fetch it from wherever the app is hosted.
    const streamUrl = isHls
      ? makeProxyUrl(absoluteUrl, { ...proxyHeaders, rewrite: "m3u8" })
      : // Vumeto's file relay ("Media is available inside the player") only answers
        // media-element requests, so the player's fetch headers travel with the URL.
        makeProxyUrl(absoluteUrl, {
          ...proxyHeaders,
          "sec-fetch-dest": "video",
          "sec-fetch-mode": "no-cors",
          "sec-fetch-site": "same-origin",
        });

    if (isHls) {
      streams.push({
        id,
        type: "hls",
        playlist: streamUrl,
        flags: [flags.CORS_ALLOWED],
        captions,
      });
      return;
    }

    streams.push({
      id,
      type: "file",
      qualities: { unknown: { type: "mp4", url: streamUrl } },
      flags: [flags.CORS_ALLOWED],
      captions,
    });
  });

  return streams;
}

export function extractVumetoProviders(html: string): string[] {
  const tag = html.match(/<meta\b[^>]*name=["']vumeto-session["'][^>]*>/i)?.[0];
  const providers = tag?.match(/\bdata-providers=["']([^"']*)["']/i)?.[1];
  if (!providers) return [];
  return providers
    .split(",")
    .map((provider) => provider.trim())
    .filter((provider) => provider.length > 0);
}

// Every Vumeto provider resolves against the same player page; sharing the
// in-flight request means the page is fetched once instead of once per provider.
const vumetoPageRequests = new Map<string, Promise<string>>();

function loadVumetoEmbedPage(ctx: HindiScrapeContext, embedPageUrl: string): Promise<string> {
  const pending = vumetoPageRequests.get(embedPageUrl);
  if (pending) return pending;

  const request = withUpstreamTimeout(
    ctx.proxiedFetcher<string>(embedPageUrl, { headers: { Referer: `${vumetoPlayerOrigin}/` } }),
    10_000,
  ).finally(() => {
    vumetoPageRequests.delete(embedPageUrl);
  });
  vumetoPageRequests.set(embedPageUrl, request);
  return request;
}

// Sources that resolve the same provider for the same title (e.g. Zen Sub and
// Zen Dub) share one in-flight player resolve instead of racing two requests.
const vumetoResolveRequests = new Map<string, Promise<VumetoResolveResponse>>();
// The player answers 503 when two different providers are resolved at the same
// moment, so every resolve waits for the one before it.
let vumetoResolveQueue: Promise<unknown> = Promise.resolve();

function resolveVumeto(ctx: HindiScrapeContext, providerId: string): Promise<VumetoResolveResponse> {
  const media = ctx.media;
  const key =
    media.type === "show"
      ? `${providerId}|show|${media.tmdbId}|${media.season.number}|${media.episode.number}`
      : `${providerId}|movie|${media.tmdbId}`;
  const pending = vumetoResolveRequests.get(key);
  if (pending) return pending;
  const request = vumetoResolveQueue
    .catch(() => undefined)
    .then(() => resolveVumetoRequest(ctx, providerId))
    .finally(() => {
      vumetoResolveRequests.delete(key);
    });
  vumetoResolveQueue = request.catch(() => undefined);
  vumetoResolveRequests.set(key, request);
  return request;
}

async function resolveVumetoRequest(ctx: HindiScrapeContext, providerId: string): Promise<VumetoResolveResponse> {
  ctx.progress(10);
  const embedPageUrl = `${vumetoPlayerOrigin}${vumetoEmbedPath(ctx.media)}`;
  const page = await loadVumetoEmbedPage(ctx, embedPageUrl);
  const session = typeof page === "string" ? extractVumetoSession(page) : null;
  if (!session) throw new NotFoundError("No streams found");

  // The player tells us which providers exist for this title; asking for any
  // other one just answers "Unknown provider".
  const listedProviders = typeof page === "string" ? extractVumetoProviders(page) : [];
  if (listedProviders.length > 0 && !listedProviders.includes(providerId)) {
    throw new NotFoundError("Provider not available for this title");
  }

  ctx.progress(35);
  const query = new URLSearchParams();
  query.set("type", ctx.media.type === "show" ? "tv" : "movie");
  query.set("id", ctx.media.tmdbId);
  if (ctx.media.type === "show") {
    query.set("season", ctx.media.season.number.toString());
    query.set("episode", ctx.media.episode.number.toString());
  }
  query.set("provider", providerId);

  const resolveUrl = `${vumetoPlayerOrigin}/_player/resolve?${query.toString()}`;
  const resolveHeaders = {
    "X-Vumeto-Session": session,
    Referer: embedPageUrl,
    Origin: vumetoPlayerOrigin,
  };
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await withUpstreamTimeout(
        ctx.proxiedFetcher<VumetoResolveResponse | string>(resolveUrl, { headers: resolveHeaders }),
        9_000,
      );
      const parsed = parseJsonResponse<VumetoResolveResponse>(response);
      if (Array.isArray(parsed?.sources) && parsed.sources.length > 0) return parsed;
      if (parsed?.error) {
        const message = parsed.error.trim().slice(0, 160);
        // A definitive answer from the player ("Unknown provider", no source for
        // this title) should not be retried; anything else may be a busy moment.
        if (/unknown provider/i.test(message)) throw new NotFoundError(message);
        lastError = new NotFoundError(message);
      } else if (
        Array.isArray(parsed?.sources) &&
        parsed.sources.length === 0 &&
        Array.isArray(parsed?.pendingProviders) &&
        parsed.pendingProviders.length === 0
      ) {
        // The player answers 503 with an empty source list and nothing pending
        // once every provider has come back empty: the title is not carried.
        throw new NotFoundError("Player has no source for this title");
      } else {
        lastError = new NotFoundError("No streams found");
      }
    } catch (error) {
      if (error instanceof NotFoundError && /unknown provider|has no source/i.test(error.message)) throw error;
      lastError = error;
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 350 : 700));
  }
  if (lastError instanceof Error) throw lastError;
  return { sources: [] };
}

async function scrapeVumeto(ctx: HindiScrapeContext, providerId: string): Promise<SourcererOutput> {
  const response = await resolveVumeto(ctx, providerId);

  ctx.progress(85);
  const streams = buildVumetoStreams(response, {
    referer: `${vumetoPlayerOrigin}${vumetoEmbedPath(ctx.media)}`,
    origin: vumetoPlayerOrigin,
  });
  if (streams.length === 0) {
    const reason = typeof response?.error === "string" ? response.error.trim().slice(0, 160) : "";
    throw new NotFoundError(reason || "No streams found");
  }

  ctx.progress(100);
  return { embeds: [], stream: streams };
}

/** Vumeto's Zen anime resolver hands back aniembed.se player embeds instead of raw streams. */
async function scrapeVumetoAnime(ctx: HindiScrapeContext): Promise<SourcererOutput> {
  ctx.progress(30);
  const fallbackUrls: string[] = [];
  for (const lang of ["sub", "dub"] as const) {
    const url = await aniListEmbedUrl(ctx, lang);
    if (url && !fallbackUrls.includes(url)) fallbackUrls.push(url);
  }
  let embeds = fallbackUrls.map((url) => ({ embedId: zenEmbedId, url }));

  if (embeds.length === 0) {
    let response: VumetoResolveResponse | null = null;
    let failure = "";
    try {
      response = await resolveVumeto(ctx, "aniembed");
    } catch (error) {
      failure = error instanceof Error ? error.message : "";
    }
    embeds = (Array.isArray(response?.sources) ? response!.sources : [])
      .map((source) => (source && typeof source.url === "string" ? source.url.trim() : ""))
      .filter((url) => /^https:\/\/aniembed\.se\//i.test(url))
      .filter((url, index, list) => list.indexOf(url) === index)
      .map((url) => ({ embedId: zenEmbedId, url }));
    if (embeds.length === 0) {
      const reason = typeof response?.error === "string" ? response.error.trim().slice(0, 160) : failure.slice(0, 160);
      throw new NotFoundError(reason || "No streams found");
    }
  }

  ctx.progress(100);
  return { embeds, stream: [] };
}

export function extractAniEmbedSlug(payload: unknown): string | null {
  const seen = new Set<unknown>();
  const strings: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string") {
      strings.push(value);
      return;
    }
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    Object.values(value as Record<string, unknown>).forEach(collect);
  };
  collect(payload);
  return strings.find((value) => /^[a-z0-9]+(?:-[a-z0-9]+)+$/i.test(value)) ?? null;
}

/** Reads the sub/dub provider list the aniembed page was rendered with (SvelteKit devalue nodes). */
export function extractAniEmbedProviders(payload: unknown, lang: "sub" | "dub"): string[] {
  const nodes = (payload as { nodes?: unknown } | null | undefined)?.nodes;
  if (!Array.isArray(nodes)) return [];

  const data = nodes
    .map((node) => (node && typeof node === "object" ? (node as { data?: unknown }).data : undefined))
    .find((value): value is unknown[] => Array.isArray(value));
  if (!data) return [];

  const resolve = (value: unknown, depth = 0): unknown => {
    if (typeof value !== "number") return value;
    if (value < 0 || depth > 4) return undefined;
    return resolve(data[value], depth + 1);
  };

  const holder = data.find((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const record = entry as Record<string, unknown>;
    return "subProviders" in record || "dubProviders" in record;
  }) as Record<string, unknown> | undefined;
  if (!holder) return [];

  const list = resolve(holder[lang === "sub" ? "subProviders" : "dubProviders"]);
  if (!Array.isArray(list)) return [];

  const providers: Array<{ id: string; preferred: boolean }> = [];
  const seen = new Set<string>();
  for (const item of list) {
    const entry = resolve(item);
    const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    const idValue = record ? resolve(record.id) : entry;
    const preferred = record ? resolve(record.default) === true : false;
    if (typeof idValue !== "string" || !idValue || seen.has(idValue)) continue;
    seen.add(idValue);
    providers.push({ id: idValue, preferred });
  }
  return providers.sort((a, b) => Number(b.preferred) - Number(a.preferred)).map((provider) => provider.id);
}

export function normalizeAnimeTitle(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function pickAniListMatch(
  results: AniListMedia[],
  title: string,
  releaseYear: number,
  mediaType: "movie" | "show",
): AniListMedia | null {
  const wanted = normalizeAnimeTitle(title);
  const preferredFormat = mediaType === "movie" ? "MOVIE" : "TV";
  const ranked = results
    .filter((entry): entry is AniListMedia & { id: number } => typeof entry?.id === "number")
    .map((entry) => {
      const names = [entry.title?.romaji, entry.title?.english, ...(Array.isArray(entry.synonyms) ? entry.synonyms : [])].filter(
        (name): name is string => typeof name === "string" && name.length > 0,
      );
      const exact = names.some((name) => normalizeAnimeTitle(name) === wanted) ? 0 : 1;
      const formatRank = entry.format === preferredFormat ? 0 : entry.format === "TV_SHORT" ? 1 : 2;
      const yearDiff =
        typeof entry.seasonYear === "number" && releaseYear > 0 ? Math.abs(entry.seasonYear - releaseYear) : 9;
      return { entry, exact, formatRank, yearDiff };
    })
    .sort(
      (a, b) =>
        a.exact - b.exact ||
        a.formatRank - b.formatRank ||
        a.yearDiff - b.yearDiff ||
        (b.entry.episodes ?? 0) - (a.entry.episodes ?? 0),
    );
  return ranked[0]?.entry ?? null;
}

const aniListMatches = new Map<string, { value: AniListMedia | null; expiresAt: number }>();
const aniListMatchTtlMs = 10 * 60 * 1000;
const aniListMissTtlMs = 60 * 1000;

async function aniListEmbedUrl(ctx: HindiScrapeContext, lang: "sub" | "dub"): Promise<string | null> {
  const media = ctx.media;
  const episode = media.type === "movie" ? 1 : media.episode.number;
  const key = `${media.type}:${normalizeAnimeTitle(media.title)}:${media.releaseYear ?? ""}`;
  const cached = aniListMatches.get(key);
  let match: AniListMedia | null;
  if (cached && cached.expiresAt > Date.now()) {
    match = cached.value;
  } else {
    match = null;
    let resolved = false;
    try {
      const raw = await ctx.fetcher<AniListResponse | string>(aniListEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query: aniListSearchQuery, variables: { search: media.title } }),
      });
      const response = parseJsonResponse<AniListResponse>(raw);
      const results = Array.isArray(response?.data?.Page?.media) ? response.data!.Page!.media! : [];
      match = pickAniListMatch(results, media.title, media.releaseYear ?? 0, media.type === "movie" ? "movie" : "show");
      resolved = true;
    } catch {
      // AniList unreachable: leave it uncached so the next scrape tries again.
    }
    if (resolved) {
      aniListMatches.set(key, {
        value: match,
        expiresAt: Date.now() + (match ? aniListMatchTtlMs : aniListMissTtlMs),
      });
    }
  }
  if (match && typeof match.id === "number") {
    return `${aniEmbedOrigin}/e/${match.id}/${episode}?lang=${lang}`;
  }
  return null;
}

function buildAniEmbedStreams(response: AniEmbedSourcesResponse): Stream[] {
  if (!Array.isArray(response?.sources)) return [];
  const headerValue = (name: string) =>
    Object.entries(response.headers ?? {}).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  const referer = headerValue("referer") || `${animexOrigin}/`;
  const origin = headerValue("origin") || "";
  const userAgent = headerValue("user-agent") || "";
  const cookie = headerValue("cookie") || "";
  const proxyParams: Record<string, string> = { referer };
  if (origin) proxyParams.origin = origin;
  if (userAgent) proxyParams["user-agent"] = userAgent;
  if (cookie) proxyParams.cookie = cookie;
  const streams: Stream[] = [];

  response.sources.forEach((source) => {
    if (!source || typeof source.url !== "string" || !source.url) return;
    let absoluteUrl: string;
    try {
      absoluteUrl = new URL(source.url, `${aniEmbedOrigin}/`).toString();
    } catch {
      return;
    }
    if (!/^https?:/i.test(absoluteUrl)) return;

    const type = (source.type ?? "").toLowerCase();
    const isHls = /mpegurl/.test(type) || /\.(?:m3u8|txt)(?:\?|$)/i.test(absoluteUrl);
    const id = streams.length === 0 ? "primary" : `mirror-${streams.length}`;
    if (isHls) {
      streams.push({
        id,
        type: "hls",
        playlist: makeProxyUrl(absoluteUrl, { ...proxyParams, rewrite: "m3u8" }),
        flags: [flags.CORS_ALLOWED],
        captions: [],
      });
      return;
    }
    if (/dash\+xml/.test(type) || /\.mpd(?:\?|$)/i.test(absoluteUrl)) return;

    streams.push({
      id,
      type: "file",
      qualities: { unknown: { type: "mp4", url: makeProxyUrl(absoluteUrl, proxyParams) } },
      flags: [flags.CORS_ALLOWED],
      captions: [],
    });
  });

  return streams;
}

type AniEmbedScrapeContext = {
  proxiedFetcher: EmbedScrapeContext["proxiedFetcher"];
  progress: EmbedScrapeContext["progress"];
};

// Zen Sub, Zen Dub and the Zen embed scrape the same players for one episode;
// share the AnimeX replies so the provider API is asked once per episode.
const aniEmbedSourcesCache = new Map<string, { value: AniEmbedSourcesResponse | null; expiresAt: number }>();
const aniEmbedSourcesHitTtlMs = 2 * 60 * 1000;
const aniEmbedSourcesMissTtlMs = 30 * 1000;

export function resetAniEmbedCacheForTests() {
  aniEmbedSourcesCache.clear();
  aniListMatches.clear();
}

async function loadAniEmbedSources(ctx: AniEmbedScrapeContext, url: string): Promise<AniEmbedSourcesResponse | null> {
  const cached = aniEmbedSourcesCache.get(url);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  try {
    const response = await ctx.proxiedFetcher<AniEmbedSourcesResponse>(url, {
      headers: { Referer: `${aniEmbedOrigin}/` },
    });
    const value = response && typeof response === "object" ? response : null;
    const hasSources = Array.isArray(value?.sources) && value!.sources!.length > 0;
    aniEmbedSourcesCache.set(url, {
      value,
      expiresAt: Date.now() + (hasSources ? aniEmbedSourcesHitTtlMs : aniEmbedSourcesMissTtlMs),
    });
    return value;
  } catch {
    aniEmbedSourcesCache.set(url, { value: null, expiresAt: Date.now() + aniEmbedSourcesMissTtlMs });
    return null;
  }
}

async function scrapeAniEmbedUrl(ctx: AniEmbedScrapeContext, embedUrl: string, onlyProvider?: string): Promise<{ stream: Stream[] }> {
  let url: URL;
  try {
    url = new URL(embedUrl);
  } catch {
    throw new NotFoundError("No streams found");
  }
  const match = url.pathname.match(/^\/e\/([^/]+)\/(\d+)/);
  if (!match) throw new NotFoundError("No streams found");
  const [, anilistId, episode] = match;
  const lang = url.searchParams.get("lang") === "dub" ? "dub" : "sub";

  ctx.progress(20);
  const data = await ctx.proxiedFetcher<unknown>(`${aniEmbedOrigin}/e/${anilistId}/${episode}/__data.json?lang=${lang}`, {
    headers: { Referer: `${aniEmbedOrigin}/` },
  });
  const slug = extractAniEmbedSlug(data);
  if (!slug) throw new NotFoundError("No streams found");
  // Query only the players the aniembed page itself lists (preferred first);
  // the static list stays as a fallback when the page data carries none.
  const listedProviders = extractAniEmbedProviders(data, lang);
  const providerIds = onlyProvider ? [onlyProvider] : listedProviders.length > 0 ? listedProviders : zenEmbedProviders;

  ctx.progress(50);
  const streams: Stream[] = [];
  const fallbackStreams: Stream[] = [];
  for (const providerId of providerIds) {
    const sourcesUrl = `${animexApiBase}/rest/api/sources?id=${encodeURIComponent(slug)}&epNum=${episode}&type=${lang}&providerId=${providerId}`;
    const response = await loadAniEmbedSources(ctx, sourcesUrl);
    const built: Stream[] = [];
    const seenStreams = new Set<string>();
    for (const stream of buildAniEmbedStreams(response ?? {})) {
      const key =
        stream.type === "hls" ? stream.playlist : JSON.stringify((stream as Extract<Stream, { type: "file" }>).qualities);
      if (seenStreams.has(key)) continue;
      seenStreams.add(key);
      built.push(stream);
    }
    if (built.length === 0) continue;

    // Probe the player's streams and keep the first provider that really
    // delivers a segment. Stopping there keeps the request count low so the
    // anime CDNs do not answer a burst with a block.
    ctx.progress(70);
    const probes = await Promise.all(built.map((stream) => probeAniEmbedStream(ctx, stream)));
    const working = built.filter((_stream, index) => probes[index]);
    if (working.length > 0) {
      streams.push(...working);
      break;
    }
    fallbackStreams.push(...built);
  }

  // When every probe failed (a busy CDN), still hand the streams to the runner:
  // its own verification gets a second look at them.
  const ordered = streams.length > 0 ? streams : fallbackStreams;
  if (ordered.length === 0) throw new NotFoundError("No streams found");
  ordered.forEach((stream, index) => {
    stream.id = index === 0 ? "primary" : `mirror-${index}`;
  });

  ctx.progress(100);
  return { stream: ordered };
}

function firstProxiedUrlInManifest(manifest: string): string | null {
  return (
    manifest
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith("http")) ?? null
  );
}

async function probeAniEmbedStream(ctx: AniEmbedScrapeContext, stream: Stream): Promise<boolean> {
  if (stream.type !== "hls") return true;
  try {
    const manifest = await ctx.proxiedFetcher<unknown>(stream.playlist);
    if (typeof manifest !== "string" || !manifest.includes("#EXTM3U")) return false;
    let next = firstProxiedUrlInManifest(manifest);
    if (!next) return false;
    if (manifest.includes("#EXT-X-STREAM-INF")) {
      const variant = await ctx.proxiedFetcher<unknown>(next);
      if (typeof variant !== "string" || !variant.includes("#EXTM3U")) return false;
      next = firstProxiedUrlInManifest(variant);
      if (!next) return false;
    }
    const segment = await ctx.proxiedFetcher<string>(next, { headers: { Range: "bytes=0-255" } });
    return typeof segment === "string" && segment.length > 0 && !segment.trimStart().startsWith("<");
  } catch {
    return false;
  }
}

async function scrapeAniEmbed(ctx: EmbedScrapeContext): Promise<{ stream: Stream[] }> {
  return scrapeAniEmbedUrl(ctx, ctx.url);
}

function makeZenEmbed(): BuiltinEmbed {
  return {
    id: zenEmbedId,
    name: "Zen",
    rank: 690,
    type: "embed",
    disabled: false,
    mediaTypes: undefined,
    scrape: scrapeAniEmbed,
  };
}

async function resolveAnimeEmbedUrls(ctx: HindiScrapeContext): Promise<string[]> {
  const response = await resolveVumeto(ctx, "aniembed");
  return (Array.isArray(response.sources) ? response.sources : [])
    .map((source) => (source && typeof source.url === "string" ? source.url.trim() : ""))
    .filter((url) => /^https:\/\/aniembed\.se\//i.test(url))
    .filter((url, index, list) => list.indexOf(url) === index);
}

async function vumetoAnimeEmbedUrl(ctx: HindiScrapeContext, lang: "sub" | "dub"): Promise<string | null> {
  try {
    const urls = await resolveAnimeEmbedUrls(ctx);
    return (
      urls.find((url) => {
        try {
          return (new URL(url).searchParams.get("lang") || "sub") === lang;
        } catch {
          return false;
        }
      }) ?? null
    );
  } catch {
    return null;
  }
}

async function findAnimeEmbedUrl(ctx: HindiScrapeContext, lang: "sub" | "dub"): Promise<string | null> {
  // AniList answers fast and does not sit behind the Vumeto resolve queue, so
  // it goes first; Vumeto's aniembed mapping stays as the fallback.
  return (await aniListEmbedUrl(ctx, lang)) ?? (await vumetoAnimeEmbedUrl(ctx, lang));
}

/** Zen's anime sources come in separate sub and dub flavours; each gets its own source entry. */
async function scrapeZenAnime(ctx: HindiScrapeContext, lang: "sub" | "dub", onlyProvider?: string): Promise<SourcererOutput> {
  const embedUrl = await findAnimeEmbedUrl(ctx, lang);
  if (!embedUrl) throw new NotFoundError("No streams found");

  ctx.progress(60);
  const result = await scrapeAniEmbedUrl(ctx, embedUrl, onlyProvider);
  const streams: Array<Stream & { audioLanguage?: string }> = (result.stream ?? []).map((stream) => ({
    ...stream,
    ...(lang === "dub" ? { audioLanguage: "en" } : {}),
  }));
  if (streams.length === 0) throw new NotFoundError("No streams found");
  ctx.progress(100);
  return { embeds: [], stream: streams };
}

/** Every Zen player gets its own source entry per audio language so sub and dub both work. */
function makeZenProviderSources(lang: "sub" | "dub" = "dub", baseRank?: number): BuiltinSource[] {
  const rank = baseRank ?? (lang === "dub" ? 584 : 577);
  return zenEmbedProviders.map((provider, index) =>
    makeZenAnimeSource(lang, provider, baseRank === 0 ? 0 : rank - index),
  );
}

function makeZenAnimeSource(lang: "sub" | "dub", onlyProvider?: string, rank = lang === "dub" ? 653 : 652): BuiltinSource {
  const langLabel = lang === "dub" ? "Zen Dub" : "Zen Sub";
  const providerLabel = onlyProvider ? ` · ${onlyProvider[0].toUpperCase()}${onlyProvider.slice(1)}` : "";
  return {
    id: onlyProvider ? `${lang === "dub" ? "zendub" : "zensub"}-${onlyProvider}` : lang === "dub" ? "zendub" : "zensub",
    name: `${langLabel}${providerLabel}`,
    rank,
    type: "source",
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes: ["movie", "show"],
    scrapeMovie: (ctx: MovieScrapeContext) => scrapeZenAnime(ctx, lang, onlyProvider),
    scrapeShow: (ctx: ShowScrapeContext) => scrapeZenAnime(ctx, lang, onlyProvider),
  };
}

function vidRiftPath(media: HindiScrapeContext["media"]): string {
  const tmdbId = encodeURIComponent(media.tmdbId);
  if (media.type === "show") {
    return `/tv/${tmdbId}/${media.season.number}/${media.episode.number}`;
  }
  return `/movie/${tmdbId}`;
}

async function scrapeVidRift(ctx: HindiScrapeContext, onlyProvider?: string): Promise<SourcererOutput> {
  const path = vidRiftPath(ctx.media);
  const headers = { Referer: `${vidRiftOrigin}/` };

  ctx.progress(15);
  let boot: VidRiftBootResponse | null = null;
  for (let attempt = 0; attempt < 2 && !boot; attempt += 1) {
    try {
      const parsed = parseJsonResponse<VidRiftBootResponse>(
        await withUpstreamTimeout(
          ctx.fetcher<VidRiftBootResponse | string>(`${vidRiftOrigin}/api/boot${path}`, { headers }),
          9_000,
        ),
      );
      if (parsed?.meta) boot = parsed;
    } catch {
      // A dropped boot request gets one more try.
    }
    if (!boot && attempt === 0) await new Promise((resolve) => setTimeout(resolve, 350));
  }
  const meta = boot?.meta;
  const token = meta?.playbackToken;

  const entries: Array<{ name: string; url: string; kind: "hls" | "file" }> = [];
  const seenUrls = new Set<string>();
  const addEntry = (url: unknown, name: string, typeHint?: string) => {
    if (typeof url !== "string" || !url) return;
    let absoluteUrl: string;
    try {
      absoluteUrl = new URL(url, `${vidRiftOrigin}/`).toString();
    } catch {
      return;
    }
    if (!/^https?:/i.test(absoluteUrl) || seenUrls.has(absoluteUrl)) return;
    if (/\.mpd(?:\?|$)/i.test(absoluteUrl)) return;
    const isHls = /\.m3u8(?:\?|$)/i.test(absoluteUrl) || /mpegurl|hls/i.test(typeHint ?? "") || /mpegurl|hls/i.test(name);
    const isFile = /\.mp4(?:\?|$)/i.test(absoluteUrl) || /mp4|file/i.test(typeHint ?? "");
    if (!isHls && !isFile) return;
    seenUrls.add(absoluteUrl);
    entries.push({ url: absoluteUrl, name, kind: isHls ? "hls" : "file" });
  };

  // New releases are already served straight from the boot payload before
  // the per-provider lookup has anything to give. Per-provider sources only
  // take the boot streams that belong to their provider.
  if (!onlyProvider) {
    addEntry(meta?.bigbangUrl, "BigBang", "hls");
    addEntry(meta?.bigbangFallback, "BigBang fallback", "hls");
    addEntry(meta?.selfhostUrl, "Selfhost", "hls");
    addEntry(meta?.evionUrl, "Evion", "hls");
    addEntry(meta?.vexonUrl, "Vexon", "hls");
  }
  // The boot payload also carries the already-resolved Orion streams (a direct
  // MP4 pair: original audio plus dubs). The per-provider endpoint below is
  // bound to the browser session and often answers 403, so these are the only
  // streams some titles get; read them before the lookup runs.
  if (!onlyProvider || onlyProvider === "orion") {
    (Array.isArray(meta?.orionStreams) ? meta!.orionStreams! : []).forEach((stream, index) => {
      if (!stream || typeof stream !== "object") return;
      const name =
        (typeof stream.name === "string" && stream.name) ||
        (typeof stream.label === "string" && stream.label) ||
        `Orion ${index + 1}`;
      addEntry(stream.url, name, stream.type);
    });
  }

  ctx.progress(45);
  const disabledProviders = new Set(Array.isArray(meta?.off) ? meta.off : []);
  const hintedProvider = typeof meta?.hint === "string" ? meta.hint : "";
  const providers = token
    ? (onlyProvider ? [onlyProvider] : [...(hintedProvider ? [hintedProvider] : []), ...vidRiftProviders]).filter(
        (provider, index, list) => !!provider && !disabledProviders.has(provider) && list.indexOf(provider) === index,
      )
    : [];
  // When the API starts refusing the per-provider lookup (its token is bound
  // to a browser session we do not have) every provider answers the same way,
  // so stop after a couple of empty answers instead of trying all of them.
  let consecutiveEmpty = 0;
  for (const provider of providers) {
    if (entries.length >= 12) break;
    try {
      const response = parseJsonResponse<VidRiftSourceResponse>(
        await withUpstreamTimeout(
          ctx.fetcher<VidRiftSourceResponse | string>(
            `${vidRiftOrigin}/api/source${path}?token=${encodeURIComponent(token!)}&provider=${provider}&parent=`,
            { headers },
          ),
          6_000,
        ),
      );
      const found = Array.isArray(response?.streams) ? response.streams : [];
      for (const entry of found) {
        if (entries.length >= 12) break;
        if (!entry || typeof entry.url !== "string" || !entry.url) continue;
        addEntry(entry.url, typeof entry.name === "string" && entry.name ? entry.name : provider, entry.type);
      }
      consecutiveEmpty = found.length > 0 ? 0 : consecutiveEmpty + 1;
    } catch {
      // A dead provider should not stop the next one from being tried.
      consecutiveEmpty += 1;
    }
    if (consecutiveEmpty >= 2) break;
  }

  const englishFirst = (name: string) => (/\benglish\b|\beng\b/i.test(name) ? 0 : 1);
  const ordered = [...entries].sort((a, b) => englishFirst(a.name) - englishFirst(b.name));
  const streams: Stream[] = ordered.map((entry, index) => {
    const id = index === 0 ? "primary" : `mirror-${index}`;
    if (entry.kind === "hls") {
      return {
        id,
        type: "hls",
        playlist: makeProxyUrl(entry.url, { referer: `${vidRiftOrigin}/`, rewrite: "m3u8" }),
        flags: [flags.CORS_ALLOWED],
        captions: [],
      };
    }
    return {
      id,
      type: "file",
      qualities: { unknown: { type: "mp4", url: makeProxyUrl(entry.url, { referer: `${vidRiftOrigin}/`, origin: vidRiftOrigin }) } },
      flags: [flags.CORS_ALLOWED],
      captions: [],
    } as Stream;
  });
  if (streams.length === 0) throw new NotFoundError("No streams found");

  ctx.progress(100);
  return { embeds: [], stream: streams };
}

const knownVumetoProviders = new Set(vumetoSourceConfigs.map((config) => config.provider));

/**
 * Any provider Vumeto adds to its player page is picked up automatically,
 * without shipping a new source for it. Known providers keep their own named
 * source cards; this one tries the rest and returns every stream it finds.
 */
async function scrapeVumetoScan(ctx: HindiScrapeContext): Promise<SourcererOutput> {
  const embedPageUrl = `${vumetoPlayerOrigin}${vumetoEmbedPath(ctx.media)}`;
  const page = await loadVumetoEmbedPage(ctx, embedPageUrl);
  const listed = typeof page === "string" ? extractVumetoProviders(page) : [];
  const extraProviders = listed.filter(
    (id) => !knownVumetoProviders.has(id) && !retiredVumetoProviders.has(id) && id !== "aniembed",
  );
  if (extraProviders.length === 0) throw new NotFoundError("No additional Vumeto providers");

  const streams: Stream[] = [];
  for (const providerId of extraProviders.slice(0, 6)) {
    try {
      const response = await resolveVumeto(ctx, providerId);
      streams.push(...buildVumetoStreams(response, { referer: embedPageUrl, origin: vumetoPlayerOrigin }));
    } catch {
      // A busy provider should not hide the others.
    }
  }
  if (streams.length === 0) throw new NotFoundError("No streams found");
  return { embeds: [], stream: streams };
}

function vidFastQuality(label: string | undefined, url: string): string {
  const value = (label ?? "").toLowerCase();
  if (/2160|4k/.test(value)) return "4k";
  if (/1440/.test(value)) return "1440";
  if (/1080/.test(value)) return "1080";
  if (/720/.test(value)) return "720";
  if (/480/.test(value)) return "480";
  if (/360/.test(value)) return "360";
  const match = url.match(/(\d{3,4})[pP]/);
  return match ? match[1] : "unknown";
}

async function scrapeVidFast(ctx: HindiScrapeContext): Promise<SourcererOutput> {
  const media = ctx.media;
  const tmdbId = encodeURIComponent(media.tmdbId);
  const pageUrl =
    media.type === "show"
      ? `${vidFastOrigin}/tv/${tmdbId}/${media.season.number}/${media.episode.number}`
      : `${vidFastOrigin}/movie/${tmdbId}`;
  const baseHeaders = {
    Referer: pageUrl,
    Origin: vidFastOrigin,
    "User-Agent": vidFastUserAgent,
  };

  ctx.progress(15);
  const page = await withUpstreamTimeout(
    ctx.proxiedFetcher<string | unknown>(pageUrl, { headers: { Referer: pageUrl, "User-Agent": vidFastUserAgent } }),
    12_000,
  );
  const pageText = typeof page === "string" ? page : JSON.stringify(page);
  let rawData = "";
  const nextData = pageText.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (nextData) {
    try {
      const props = JSON.stringify(JSON.parse(nextData[1]));
      const match = props.match(/"en":"([^"]+)"/);
      if (match) rawData = match[1];
    } catch {
      // fall back to the plain page patterns below
    }
  }
  if (!rawData) {
    for (const pattern of [/"en":"([^"]+)"/, /'en':'([^']+)'/, /\\"en\\":\\"([^"]+)\\"/, /data\s*=\s*"([^"]+)"/]) {
      const match = pageText.match(pattern);
      if (match) {
        rawData = match[1];
        break;
      }
    }
  }
  if (!rawData) throw new NotFoundError("No streams found");

  ctx.progress(35);
  const encryptedResponse = await withUpstreamTimeout(
    ctx.proxiedFetcher<VidFastEncryptResponse | string>(
      `${vidFastEncryptApi}?text=${encodeURIComponent(rawData)}&version=1`,
      { headers: baseHeaders },
    ),
    10_000,
  );
  const encrypted = parseJsonResponse(encryptedResponse);
  const serversUrl = encrypted?.result?.servers;
  const streamBase = encrypted?.result?.stream;
  if (encrypted?.status !== 200 || !serversUrl || !streamBase) throw new NotFoundError("No streams found");

  const tokenHeaders = { ...baseHeaders, ...(encrypted.result?.token ? { "X-CSRF-Token": encrypted.result.token } : {}) };
  const serversEncrypted = await withUpstreamTimeout(
    ctx.proxiedFetcher<string>(serversUrl, { method: "POST", headers: tokenHeaders }),
    10_000,
  );
  const serversCipher = typeof serversEncrypted === "string" ? serversEncrypted : JSON.stringify(serversEncrypted);
  const serversDecrypted = await withUpstreamTimeout(
    ctx.proxiedFetcher<VidFastDecryptResponse<VidFastServer[]> | string>(vidFastDecryptApi, {
      method: "POST",
      body: { text: serversCipher, version: "1" },
      headers: { ...baseHeaders, "Content-Type": "application/json" },
    }),
    10_000,
  );
  const serverList = parseJsonResponse(serversDecrypted)?.result;
  if (!Array.isArray(serverList) || serverList.length === 0) throw new NotFoundError("No streams found");
  const allowed = serverList.filter((server) => server?.name && vidFastServers.includes(server.name));
  const pool = (allowed.length > 0 ? allowed : serverList)
    .filter((server) => typeof server?.data === "string" && server.data)
    .slice(0, 5);
  if (pool.length === 0) throw new NotFoundError("No streams found");

  ctx.progress(60);
  const streams: Stream[] = [];
  const seen = new Set<string>();
  for (const server of pool) {
    try {
      const streamResponse = await withUpstreamTimeout(
        ctx.proxiedFetcher<string>(`${streamBase.replace(/\/+$/, "")}/${server.data}`, {
          method: "POST",
          headers: tokenHeaders,
        }),
        10_000,
      );
      const streamCipher = typeof streamResponse === "string" ? streamResponse : JSON.stringify(streamResponse);
      if (!streamCipher) continue;
      const decryptedResponse = await withUpstreamTimeout(
        ctx.proxiedFetcher<VidFastDecryptResponse<VidFastStream> | string>(vidFastDecryptApi, {
          method: "POST",
          body: { text: streamCipher, version: "1" },
          headers: { ...baseHeaders, "Content-Type": "application/json" },
        }),
        10_000,
      );
      const data = parseJsonResponse(decryptedResponse)?.result;
      const url = typeof data?.url === "string" ? data.url : "";
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      const isHls = /\.m3u8(?:\?|$)/i.test(url) || /mpegurl|hls/i.test(data?.quality ?? data?.label ?? "");
      const id = streams.length === 0 ? "primary" : `mirror-${streams.length}`;
      const streamHeaders = { referer: `${vidFastOrigin}/`, origin: vidFastOrigin, "user-agent": vidFastUserAgent };
      if (isHls) {
        streams.push({
          id,
          type: "hls",
          playlist: makeProxyUrl(url, { ...streamHeaders, rewrite: "m3u8" }),
          flags: [flags.CORS_ALLOWED],
          captions: [],
        });
      } else {
        streams.push({
          id,
          type: "file",
          qualities: {
            [vidFastQuality(data?.quality ?? data?.label, url)]: {
              type: "mp4",
              url: makeProxyUrl(url, streamHeaders),
            },
          },
          flags: [flags.CORS_ALLOWED],
          captions: [],
        } as unknown as Stream);
      }
    } catch {
      // A dead server should not hide the next one.
    }
  }
  if (streams.length === 0) throw new NotFoundError("No streams found");
  ctx.progress(100);
  return { embeds: [], stream: streams };
}

function makeVidFastSource(): BuiltinSource {
  return {
    id: "vidfast",
    name: "VidFast",
    rank: 647,
    type: "source",
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes: ["movie", "show"],
    scrapeMovie: (ctx: MovieScrapeContext) => scrapeVidFast(ctx),
    scrapeShow: (ctx: ShowScrapeContext) => scrapeVidFast(ctx),
  };
}

async function scrapeVidzee(ctx: HindiScrapeContext, onlyServer?: string): Promise<SourcererOutput> {
  const media = ctx.media;
  const tmdbId = encodeURIComponent(media.tmdbId);
  const streamPath =
    media.type === "show"
      ? `/streams/tv/${tmdbId}/${media.season.number}/${media.episode.number}`
      : `/streams/movie/${tmdbId}`;

  ctx.progress(20);
  const streams: Stream[] = [];
  for (const server of onlyServer ? [onlyServer] : vidzeeServers) {
    try {
      const response = await ctx.proxiedFetcher<VidzeeStreamResponse | string>(`${vidzeeApiBase}${streamPath}?s=${server}&e=0`, {
        headers: { Referer: `${vidzeeOrigin}/`, Origin: vidzeeOrigin },
      });
      const parsed = parseJsonResponse<VidzeeStreamResponse>(response);
      const url = typeof parsed?.url === "string" ? parsed.url : "";
      if (!url || !/^https?:\/\//i.test(url) || !/\.m3u8(?:\?|$)/i.test(url)) continue;

      const responseHeaders = parsed?.headers ?? {};
      const readHeader = (name: string) =>
        Object.entries(responseHeaders).find(([key]) => key.toLowerCase() === name)?.[1];
      const proxyParams: Record<string, string> = {
        referer: readHeader("referer") || `${vidzeeOrigin}/`,
        origin: readHeader("origin") || vidzeeOrigin,
        rewrite: "m3u8",
      };
      const cookie = readHeader("cookie");
      if (cookie) proxyParams.cookie = cookie;

      const language = typeof parsed?.language === "string" ? parsed.language : "";
      streams.push({
        id: streams.length === 0 ? "primary" : `mirror-${streams.length}`,
        type: "hls",
        playlist: makeProxyUrl(url, proxyParams),
        flags: [flags.CORS_ALLOWED],
        captions: [],
        ...(isEnglishSubtitleLanguage(language) ? { audioLanguage: "en" } : {}),
      } as Stream);
    } catch {
      // A dead server should not hide the next one.
    }
  }
  if (streams.length === 0) throw new NotFoundError("No streams found");
  ctx.progress(100);
  return { embeds: [], stream: streams };
}

function makeVidzeeSource(server?: string, rank = 654): BuiltinSource {
  return {
    id: server ? `vidzee-${server}` : "vidzee",
    name: server ? `Vidzee · ${server[0].toUpperCase()}${server.slice(1)}` : "Vidzee",
    rank,
    type: "source",
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes: ["movie", "show"],
    scrapeMovie: (ctx: MovieScrapeContext) => scrapeVidzee(ctx, server),
    scrapeShow: (ctx: ShowScrapeContext) => scrapeVidzee(ctx, server),
  };
}

function makeVidRiftSource(provider?: string, rank = 650): BuiltinSource {
  const providerLabel = provider ? ` · ${provider[0].toUpperCase()}${provider.slice(1)}` : "";
  return {
    id: provider ? `vidrift-${provider}` : "vidrift",
    name: `VidRift${providerLabel}`,
    rank,
    type: "source",
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes: ["movie", "show"],
    scrapeMovie: (ctx: MovieScrapeContext) => scrapeVidRift(ctx, provider),
    scrapeShow: (ctx: ShowScrapeContext) => scrapeVidRift(ctx, provider),
  };
}

function makeVidzeeSources(): BuiltinSource[] {
  return [
    makeVidzeeSource(undefined, 654),
    ...vidzeeServers.map((server, index) => makeVidzeeSource(server, 595 - index)),
  ];
}

function makeVidRiftSources(): BuiltinSource[] {
  return [makeVidRiftSource(), ...vidRiftProviders.map((provider, index) => makeVidRiftSource(provider, 600 - index))];
}

function headerValue(headers: Record<string, string> | undefined, name: string): string {
  if (!headers) return "";
  const key = Object.keys(headers).find((entry) => entry.toLowerCase() === name);
  return key ? String(headers[key] ?? "") : "";
}

function urlOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

// The VidLink encryption hash carries a short expiry, so it is only reused for a moment.
const vidLinkHashCache = new Map<string, { hash: string; expiresAt: number }>();

async function getVidLinkHash(ctx: HindiScrapeContext, tmdbId: string): Promise<string> {
  const cached = vidLinkHashCache.get(tmdbId);
  if (cached && cached.expiresAt > Date.now()) return cached.hash;

  const response = await ctx.proxiedFetcher<EncDecResponse<string> | string>(
    `${encDecApiBase}/enc-vidlink?text=${encodeURIComponent(tmdbId)}`,
  );
  const parsed = parseJsonResponse<EncDecResponse<string>>(response);
  const hash = parsed?.result;
  if (typeof hash !== "string" || !hash) throw new NotFoundError("No streams found");
  vidLinkHashCache.set(tmdbId, { hash, expiresAt: Date.now() + 90_000 });
  return hash;
}

/** VidLink answers with an HLS playlist whose CDN requires the signed cookie it returns beside it, or with direct MP4 qualities. */
async function scrapeVidLink(ctx: HindiScrapeContext): Promise<SourcererOutput> {
  const media = ctx.media;
  ctx.progress(15);
  const hash = await getVidLinkHash(ctx, media.tmdbId);
  ctx.progress(45);
  const streamPath =
    media.type === "show"
      ? `${vidLinkApiBase}/tv/${encodeURIComponent(hash)}/${media.season.number}/${media.episode.number}`
      : `${vidLinkApiBase}/movie/${encodeURIComponent(hash)}`;
  const response = await ctx.proxiedFetcher<VidLinkResponse | string>(streamPath, {
    headers: { Referer: `${vidLinkOrigin}/`, Origin: vidLinkOrigin },
  });
  const parsed = parseJsonResponse<VidLinkResponse>(response);
  const streamData = parsed?.stream;
  if (!streamData) throw new NotFoundError("No streams found");

  const captions: Stream["captions"] = [];
  for (const caption of streamData.captions ?? []) {
    if (!caption || typeof caption.url !== "string" || !caption.url) continue;
    if (!isEnglishSubtitleLanguage(caption.language)) continue;
    const streamOrigin = headerValue(streamData.playlistHeaders, "origin") || urlOrigin(caption.url) || vidLinkOrigin;
    const captionParams: Record<string, string> = {
      referer: headerValue(streamData.playlistHeaders, "referer") || `${streamOrigin}/`,
      origin: streamOrigin,
    };
    const cookie = headerValue(streamData.playlistHeaders, "cookie");
    if (cookie) captionParams.cookie = cookie;
    const url = makeProxyUrl(caption.url, captionParams);
    if (captions.some((entry) => entry.url === url)) continue;
    captions.push({
      id: `vidlink-${captions.length}`,
      type: /\.vtt(?:\?|$)/i.test(caption.url) ? "vtt" : "srt",
      url,
      language: "en",
      hasCorsRestrictions: false,
    });
    if (captions.length >= 4) break;
  }

  ctx.progress(75);
  const streams: Stream[] = [];
  const playlistUrl = typeof streamData.playlist === "string" ? streamData.playlist : "";
  const isHls =
    /\.m3u8(?:\?|$)/i.test(playlistUrl) || /hls|mpegurl/i.test(streamData.deliveryType ?? streamData.type ?? "");
  if (playlistUrl && isHls && !/\.mpd(?:\?|$)/i.test(playlistUrl)) {
    const playlistHeaders = streamData.playlistHeaders;
    const streamOrigin = headerValue(playlistHeaders, "origin") || urlOrigin(playlistUrl) || vidLinkOrigin;
    const streamReferer = headerValue(playlistHeaders, "referer") || `${streamOrigin}/`;
    const cookie = headerValue(playlistHeaders, "cookie");
    const proxyParams: Record<string, string> = { referer: streamReferer, origin: streamOrigin };
    if (cookie) proxyParams.cookie = cookie;
    streams.push({
      id: "primary",
      type: "hls",
      playlist: makeProxyUrl(playlistUrl, { ...proxyParams, rewrite: "m3u8" }),
      flags: [flags.CORS_ALLOWED],
      captions,
      audioLanguage: "en",
    } as Stream);
  }

  const fileQualities: Record<string, { type: "mp4"; url: string }> = {};
  for (const [quality, entry] of Object.entries(streamData.qualities ?? {})) {
    const fileUrl = entry && typeof entry.url === "string" ? entry.url : "";
    if (!fileUrl || !/^https?:\/\//i.test(fileUrl) || /\.mpd(?:\?|$)/i.test(fileUrl)) continue;
    const fileOrigin = urlOrigin(fileUrl) || vidLinkOrigin;
    const fileHeaders = entry?.headers;
    const referer =
      headerValue(fileHeaders, "referer") || headerValue(streamData.playlistHeaders, "referer") || `${fileOrigin}/`;
    const origin = headerValue(fileHeaders, "origin") || headerValue(streamData.playlistHeaders, "origin") || fileOrigin;
    const cookie = headerValue(fileHeaders, "cookie") || headerValue(streamData.playlistHeaders, "cookie");
    const params: Record<string, string> = { referer, origin };
    if (cookie) params.cookie = cookie;
    fileQualities[quality] = { type: "mp4", url: makeProxyUrl(fileUrl, params) };
  }
  if (Object.keys(fileQualities).length > 0) {
    streams.push({
      id: streams.length === 0 ? "primary" : `mirror-${streams.length}`,
      type: "file",
      qualities: fileQualities,
      flags: [flags.CORS_ALLOWED],
      captions,
      audioLanguage: "en",
    } as unknown as Stream);
  }

  if (streams.length === 0) throw new NotFoundError("No streams found");
  ctx.progress(100);
  return { embeds: [], stream: streams };
}

function makeVidLinkSource(): BuiltinSource {
  return {
    id: "vidlink",
    name: "VidLink",
    rank: 649,
    type: "source",
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes: ["movie", "show"],
    scrapeMovie: scrapeVidLink,
    scrapeShow: scrapeVidLink,
  };
}

function meowTvHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    Referer: `${meowTvOrigin}/`,
    Origin: meowTvOrigin,
    "User-Agent": meowTvUserAgent,
    ...extra,
  };
}

async function fetchMeowTvTicket(ctx: HindiScrapeContext): Promise<string> {
  const response = await ctx.proxiedFetcher<MeowTvTicketResponse | string>(`${meowTvApiBase}/streams/ticket`, {
    method: "POST",
    headers: meowTvHeaders(),
  });
  const parsed = parseJsonResponse<MeowTvTicketResponse>(response);
  const ticket = parsed?.ticket;
  if (typeof ticket !== "string" || !ticket) throw new NotFoundError("No streams found");
  return ticket;
}

/** MeowTV serves an encrypted HLS URL per server; every lookup needs its own ticket. */
async function scrapeMeowTv(ctx: HindiScrapeContext, onlyServer?: string): Promise<SourcererOutput> {
  const media = ctx.media;
  const tmdbId = encodeURIComponent(media.tmdbId);
  const streamPath =
    media.type === "show"
      ? `${meowTvApiBase}/streams/tv/${tmdbId}/${media.season.number}/${media.episode.number}`
      : `${meowTvApiBase}/streams/movie/${tmdbId}`;

  ctx.progress(15);
  let stream: (Stream & { audioLanguage?: string }) | null = null;
  for (const server of onlyServer ? [onlyServer] : meowTvServers) {
    if (stream) break;
    try {
      const ticket = await fetchMeowTvTicket(ctx);
      ctx.progress(40);
      const dataResponse = await ctx.proxiedFetcher<unknown>(`${streamPath}?s=${encodeURIComponent(server)}`, {
        headers: meowTvHeaders({ "X-Stream-Ticket": ticket }),
      });
      const data = typeof dataResponse === "string" ? parseJsonResponse<unknown>(dataResponse) : dataResponse;
      if (!data || typeof data !== "object" || Array.isArray(data)) continue;
      if (typeof (data as { error?: unknown }).error === "string") continue;

      ctx.progress(70);
      const decResponse = await ctx.proxiedFetcher<EncDecResponse<MeowTvStreamResult> | string>(
        `${encDecApiBase}/dec-meowtv`,
        { method: "POST", body: { data }, headers: { "Content-Type": "application/json" } },
      );
      const decrypted = parseJsonResponse<EncDecResponse<MeowTvStreamResult>>(decResponse)?.result;
      const url = typeof decrypted?.url === "string" ? decrypted.url : "";
      if (!url || !/^https?:\/\//i.test(url) || !/\.m3u8(?:\?|$)/i.test(url)) continue;

      const language = typeof decrypted?.language === "string" ? decrypted.language : "";
      stream = {
        id: "primary",
        type: "hls",
        playlist: makeProxyUrl(url, { rewrite: "m3u8" }),
        flags: [flags.CORS_ALLOWED],
        captions: [],
        ...(isEnglishSubtitleLanguage(language) ? { audioLanguage: "en" } : {}),
      };
    } catch {
      // A dead server should not hide the next one.
    }
  }
  if (!stream) throw new NotFoundError("No streams found");

  ctx.progress(100);
  return { embeds: [], stream: [stream] };
}

function makeMeowTvSource(server?: string, rank = 648): BuiltinSource {
  const serverLabel = server ? ` · ${server[0].toUpperCase()}${server.slice(1)}` : "";
  return {
    id: server ? `meowtv-${server}` : "meowtv",
    name: `MeowTV${serverLabel}`,
    rank,
    type: "source",
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes: ["movie", "show"],
    scrapeMovie: (ctx: MovieScrapeContext) => scrapeMeowTv(ctx, server),
    scrapeShow: (ctx: ShowScrapeContext) => scrapeMeowTv(ctx, server),
  };
}

function makeMeowTvSources(): BuiltinSource[] {
  return [makeMeowTvSource(), ...meowTvServers.map((server, index) => makeMeowTvSource(server, 593 - index))];
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return base64ToBytes(padded);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Binary API replies cannot travel through the proxy as text, so the request
 * goes through the proxy's base64 mode: the scraper's proxied fetcher wraps the
 * inner proxy URL and the proxy unwraps it to the real destination.
 */
function proxiedBinaryPayloadUrl(destination: string): string {
  const proxy = new URL("/proxy", runtimeOrigin());
  proxy.searchParams.set("destination", destination);
  proxy.searchParams.set("b64", "1");
  return proxy.toString();
}

function makeCinejoyPlaylistUrl(playlist: string): string {
  const params = { referer: `${cinejoyOrigin}/`, origin: cinejoyOrigin, rewrite: "m3u8" };
  if (!isNetlifyHost()) return makeProxyUrl(playlist, params);
  // lightspeed.st refuses Netlify's Node function egress, so on Netlify its
  // streams go through the edge function instead.
  const url = new URL("/edge-proxy", runtimeOrigin());
  url.searchParams.set("destination", playlist);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

function cinejoyHeaders(): Record<string, string> {
  return {
    Accept: "*/*",
    Referer: `${cinejoyOrigin}/`,
    Origin: cinejoyOrigin,
    "User-Agent": cinejoyUserAgent,
  };
}

async function fetchCinejoyServers(ctx: HindiScrapeContext): Promise<string[]> {
  const response = await ctx.proxiedFetcher<CinejoyServersResponse | string>(`${cinejoyApiBase}/servers`, {
    headers: cinejoyHeaders(),
  });
  const parsed = parseJsonResponse<CinejoyServersResponse>(response);
  const names = (Array.isArray(parsed?.servers) ? parsed.servers : [])
    .filter((server) => server && typeof server.name === "string" && server.name)
    .filter((server) => !server.status || server.status === "ok")
    .map((server) => server.name as string);
  return names.filter((name, index) => names.indexOf(name) === index);
}

async function scrapeCinejoy(ctx: HindiScrapeContext, onlyServer?: string): Promise<SourcererOutput> {
  const media = ctx.media;
  ctx.progress(10);
  const servers = await fetchCinejoyServers(ctx).catch(() => [] as string[]);
  const candidates = onlyServer ? [onlyServer] : (servers.length > 0 ? servers : cinejoyServerNames);

  for (const server of candidates) {
    try {
      const query: Array<[string, string]> = [
        ["title", media.title],
        ["type", media.type === "show" ? "series" : "movie"],
        ["year", String(media.releaseYear ?? "")],
        ["imdb", media.imdbId ?? ""],
        ["tmdb", media.tmdbId],
        ["server", server],
      ];
      if (media.type === "show") {
        query.push(["season", String(media.season.number)], ["episode", String(media.episode.number)]);
      }
      const requestUrl = `${cinejoyApiBase}/?${query.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&")}`;
      const encryptedResponse = await ctx.proxiedFetcher<EncDecResponse<{ data?: string; state?: unknown }> | string>(
        `${encDecApiBase}/enc-cinejoy?url=${encodeURIComponent(requestUrl)}`,
      );
      // enc-dec's state is an opaque JSON value (currently an object, once a
      // string); it only has to be handed back to the decrypt call unchanged.
      const encrypted = parseJsonResponse<EncDecResponse<{ data?: string; state?: unknown }>>(encryptedResponse)?.result;
      if (!encrypted || typeof encrypted.data !== "string" || !encrypted.data || encrypted.state == null) {
        continue;
      }

      ctx.progress(40);
      const payload = base64UrlToBytes(encrypted.data);
      const binaryBase64 = await ctx.proxiedFetcher<string>(proxiedBinaryPayloadUrl(`${cinejoyApiBase}/g`), {
        method: "POST",
        body: payload,
        headers: cinejoyHeaders(),
      });
      if (typeof binaryBase64 !== "string" || !binaryBase64.trim()) continue;

      ctx.progress(70);
      const decryptedResponse = await ctx.proxiedFetcher<EncDecResponse<CinejoyPayload> | string>(
        `${encDecApiBase}/dec-cinejoy`,
        {
          method: "POST",
          body: { text: bytesToBase64Url(base64ToBytes(binaryBase64.trim())), state: encrypted.state },
          headers: { "Content-Type": "application/json" },
        },
      );
      const decrypted = parseJsonResponse<EncDecResponse<CinejoyPayload>>(decryptedResponse)?.result;
      const entries = Array.isArray(decrypted?.data?.stream) ? decrypted!.data!.stream! : [];
      const streams: Stream[] = [];
      for (const entry of entries) {
        if (!entry || typeof entry.playlist !== "string" || !entry.playlist) continue;
        if (!/^https?:\/\//i.test(entry.playlist) || !/\.m3u8(?:\?|$)/i.test(entry.playlist)) continue;
        streams.push({
          id: streams.length === 0 ? "primary" : `mirror-${streams.length}`,
          type: "hls",
          playlist: makeCinejoyPlaylistUrl(entry.playlist),
          flags: [flags.CORS_ALLOWED],
          captions: [],
        });
      }
      if (streams.length === 0) continue;

      ctx.progress(100);
      return { embeds: [], stream: streams };
    } catch {
      // A failing server should not hide the next one.
    }
  }

  throw new NotFoundError("No streams found");
}

function makeCinejoySource(server?: string, rank = 655): BuiltinSource {
  const serverLabel = server ? ` · ${server}` : "";
  return {
    id: server ? `cinejoy-${server.toLowerCase()}` : "cinejoy",
    name: `Cinejoy${serverLabel}`,
    rank,
    type: "source",
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes: ["movie", "show"],
    scrapeMovie: (ctx: MovieScrapeContext) => scrapeCinejoy(ctx, server),
    scrapeShow: (ctx: ShowScrapeContext) => scrapeCinejoy(ctx, server),
  };
}

// The servers the Cinejoy API reports as online; one source entry each so a
// title can be pinned to the server that carries it.
const cinejoyServerNames = ["Light", "Nebula", "Solara", "Polaris"];

function makeCinejoySources(): BuiltinSource[] {
  return [makeCinejoySource(), ...cinejoyServerNames.map((server, index) => makeCinejoySource(server, 641 - index))];
}

function makeVumetoSources(): BuiltinSource[] {
  return vumetoSourceConfigs.map((config) => ({
    id: config.id,
    name: config.name,
    rank: config.rank,
    type: "source" as const,
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes: [...config.mediaTypes],
    scrapeMovie: config.mediaTypes.includes("movie") ? (ctx: MovieScrapeContext) => scrapeVumeto(ctx, config.provider) : undefined,
    scrapeShow: config.mediaTypes.includes("show")
      ? config.embedsOnly
        ? scrapeVumetoAnime
        : (ctx: ShowScrapeContext) => scrapeVumeto(ctx, config.provider)
      : undefined,
  }));
}

export function applySourceOverrides(source: BuiltinSource): BuiltinSource {
  if (source.id === "2embed") {
    return {
      ...source,
      scrapeMovie: source.scrapeMovie ? scrapeTwoEmbed : undefined,
      scrapeShow: source.scrapeShow ? scrapeTwoEmbed : undefined,
    };
  }
  if (source.id === "8stream") return { ...source, name: "LookMovie", rank: 660, scrapeMovie: scrapeLookMovie, scrapeShow: scrapeLookMovie };
  if (source.id === "soapertv") return { ...source, name: "VidSpeed", rank: 658, scrapeMovie: scrapeVidSpeed, scrapeShow: scrapeVidSpeed };
  if (source.id === "primewire") return source;
  if (source.id === "mp4hydra") return { ...source, scrapeShow: undefined };
  if (source.id === "hindiscraper") {
    return {
      ...source,
      scrapeMovie: source.scrapeMovie ? scrapeHindiSource : undefined,
      scrapeShow: source.scrapeShow ? scrapeHindiSource : undefined,
    };
  }
  return source;
}

/** Some bundled scrapers return partial output; the provider runner expects `embeds` to be a list. */
export function normalizeSourceOutput(output: SourcererOutput | null | undefined): SourcererOutput {
  if (!output || typeof output !== "object") throw new NotFoundError("No streams found");
  const result = output as SourcererOutput;
  if (!Array.isArray(result.embeds)) result.embeds = [];
  if (result.stream !== undefined && !Array.isArray(result.stream)) result.stream = undefined;
  return result;
}

function withNormalizedOutput(source: BuiltinSource): BuiltinSource {
  const normalized: BuiltinSource = { ...source };
  if (source.scrapeMovie) {
    const scrapeMovie = source.scrapeMovie;
    normalized.scrapeMovie = async (ctx) => normalizeSourceOutput(await scrapeMovie(ctx));
  }
  if (source.scrapeShow) {
    const scrapeShow = source.scrapeShow;
    normalized.scrapeShow = async (ctx) => normalizeSourceOutput(await scrapeShow(ctx));
  }
  return normalized;
}

// Bundled sources whose upstreams are gone or unusable (dead 502 hosts and
// scrapers that only ever returned "not found") are left out so the source list
// shows the ones that can really deliver. LookMovie and VidSpeed are the two
// bundled scrapers kept; the rest come from Vumeto, VidRift and local overrides.
const retiredBuiltinSourceIds = new Set([
  "2embed",
  "primewire",
  "hindiscraper",
  "whvxMirrors",
  "streambox",
  "ee3",
  "mp4hydra",
  "catflix",
  "nites",
  "m4ufree",
  "tugaflix",
  "hdrezka",
  "moviplus",
  "netmirror",
  "stfu",
  "ridomovies",
  "smashystream",
  "vidsrc",
  "vidsrcto",
  "filmxy",
  "flixhq",
  "insertunit",
  "lookmovie",
  "showbox",
  "zoechip",
  "goojara",
  "warezcdn",
  "dodo",
  "nepu",
  "whvx",
  "nsbx",
]);

// LookMovie and VidSpeed now answer on the configured Netlify routes. Let
// per-title media checks decide their availability instead of hiding them.
const netlifyBlockedSourceIds = new Set(["vidrift"]);

function isNetlifyHost(): boolean {
  try {
    return /(^|\.)netlify\.(app|com)$/.test(window.location.hostname);
  } catch {
    return false;
  }
}

function makeLookMovieQualitySources(): BuiltinSource[] {
  const qualities = ["1080p", "720p", "480p"];
  return qualities.map(
    (quality) =>
      ({
        id: `8stream-${quality}`,
        name: `LookMovie · ${quality}`,
        rank: 0,
        type: "source",
        disabled: false,
        flags: [flags.CORS_ALLOWED],
        mediaTypes: ["movie", "show"],
        scrapeMovie: (ctx: MovieScrapeContext) => scrapeLookMovie(ctx, quality),
        scrapeShow: (ctx: ShowScrapeContext) => scrapeLookMovie(ctx, quality),
      }) as BuiltinSource,
  );
}

// Sources are tried in this order, most reliable first. The top tier comes from
// real playback results on the device: VidNest Alfa leads (FlixHQ's audio is
// sometimes pitched high), followed by the strongest background-verified
// performers, then the Cinejoy and LookMovie families. Everything else keeps
// its provider rank beneath them, and sources known to be poor fits (VidRift
// and VidRock, whose encodes are mostly non-English) sit at the very bottom.
const curatedSourceRanks: Record<string, number> = {
  "vidnest-alfa": 1000,
  "vidprime-echo": 995,
  "tizen-allinone-vidrock": 990,
  "cb-vidrock": 985,
  "vidprime-pulse": 980,
  "vidprime-quasar": 975,
  "vidnest-beta": 965,
  cinejoy: 960,
  "cinejoy-light": 959,
  "cinejoy-nebula": 958,
  "cinejoy-solara": 957,
  "cinejoy-polaris": 956,
  "8stream": 900,
  soapertv: 899,
  movy: 898,
  videasy: 897,
  vidlink: 896,
  "7movies": 895,
  vidzee: 894,
  meowtv: 892,
  vidfast: 891,
  uwu: 890,
  streamm4u: 889,
  "vidy-miami": 888,
  "moviebox-0930": 887,
  "vumeto-scan": 886,
  zendub: 885,
  zensub: 884,
  "8stream-1080p": 883,
  "8stream-720p": 882,
  "8stream-480p": 881,
};

function applyCuratedSourceRank(source: BuiltinSource): void {
  const curated = curatedSourceRanks[source.id];
  if (curated !== undefined) {
    source.rank = curated;
    return;
  }
  if (source.id === "vidrift" || source.id.startsWith("vidrift-")) source.rank = 0;
}

export function getLocalSources(): BuiltinSource[] {
  const hideNetlifyBlocked = isNetlifyHost();
  const candidates: BuiltinSource[] = [
    ...getBuiltinSources()
      .filter((source) => !retiredBuiltinSourceIds.has(source.id))
      .map(applySourceOverrides),
    ...makeVumetoSources(),
    makeVidFastSource(),
    makeVidLinkSource(),
    ...makeMeowTvSources(),
    ...makeCinejoySources(),
    ...makeVidzeeSources(),
    {
      id: "vumeto-scan",
      name: "Vumeto Auto",
      rank: 645,
      type: "source" as const,
      disabled: false,
      flags: [flags.CORS_ALLOWED],
      mediaTypes: ["movie", "show"],
      scrapeMovie: scrapeVumetoScan,
      scrapeShow: scrapeVumetoScan,
    },
    makeZenAnimeSource("sub"),
    makeZenAnimeSource("dub"),
    ...makeZenProviderSources("sub", 0),
    ...makeZenProviderSources("dub"),
    ...makeLookMovieQualitySources(),
    ...makeExtraSources(),
    ...(getScoutedSources() as unknown as BuiltinSource[]),
    ...makeVidRiftSources(),
  ];
  const seen = new Set<string>();
  const unique = candidates.filter((source) => {
    if (seen.has(source.id)) return false;
    seen.add(source.id);
    return true;
  });
  for (const source of unique) applyCuratedSourceRank(source);
  const usedRanks = new Set(unique.map((source) => source.rank).filter((rank) => rank !== 0));
  let nextExtraRank = 570;
  for (const source of unique) {
    if (source.rank !== 0) continue;
    while (usedRanks.has(nextExtraRank)) nextExtraRank -= 1;
    source.rank = nextExtraRank;
    usedRanks.add(nextExtraRank);
    nextExtraRank -= 1;
  }
  return unique
    .filter((source) => !hideNetlifyBlocked || !netlifyBlockedSourceIds.has(source.id))
    .map(withNormalizedOutput)
    .sort((a, b) => sourcePriorityScore(b.id, b.rank) - sourcePriorityScore(a.id, a.rank));
}

export function getLocalEmbeds(): BuiltinEmbed[] {
  return [...getBuiltinEmbeds().map(applyEmbedOverrides), makeZenEmbed()];
}

export function applyEmbedOverrides(embed: BuiltinEmbed): BuiltinEmbed {
  if (embed.id !== "amzn" && embed.id !== "ntflx") return embed;

  const originalScrape = embed.scrape;
  return {
    ...embed,
    scrape: async (ctx: EmbedScrapeContext) => {
      const output = await originalScrape(ctx);
      if (!output || !Array.isArray(output.stream)) throw new NotFoundError("Provider returned no stream list");
      return output;
    },
  };
}
