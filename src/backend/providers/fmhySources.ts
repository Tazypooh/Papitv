import type { SourcererOutput, Stream } from "@movie-web/providers";

import { makeProxyUrl } from "@/backend/providers/proxyUrl";

type BuiltinSource = ReturnType<typeof import("@movie-web/providers").getBuiltinSources>[number];
type MovieScrapeContext = Parameters<NonNullable<BuiltinSource["scrapeMovie"]>>[0];
type ShowScrapeContext = Parameters<NonNullable<BuiltinSource["scrapeShow"]>>[0];
type ScrapeContext = MovieScrapeContext | ShowScrapeContext;

const SEVEN_MOVIES_ORIGIN = "https://7movies.ac";
const MOVY_ORIGIN = "https://www.movy.sx";
const MOVY_API = "https://api.wecollege.net";
const MOVY_SUBS_API = "https://subtitles.vidy.st/search";
const MOVY_SERVERS = ["miami", "boise", "nashville", "chicago", "vegas"];
const MOVY_PRIMARY_SERVERS = MOVY_SERVERS.slice(0, 2);
const MOVY_FALLBACK_SERVERS = MOVY_SERVERS.slice(2);
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";
const MEDIA_UA = "okhttp/4.12.0";
const qualityRank: Record<string, number> = { "4k": 60, "1080": 50, "720": 40, "480": 30, "360": 20, unknown: 10 };
const requestTimeoutMs = 8_000;
const cacheTtlMs = 5 * 60_000;

type DownloadRow = {
  token?: unknown;
  quality?: unknown;
  languages?: unknown;
  file?: unknown;
  size?: unknown;
  bytes?: unknown;
};

type MovySourceEntry = { quality?: unknown; url?: unknown };
type MovySourcesResponse = {
  sources?: MovySourceEntry[];
  playlist?: unknown;
  subtitles?: Array<{ url?: unknown; language?: unknown; display?: unknown }>;
};

const lookupCache = new Map<string, { expiresAt: number; pending: Promise<SourcererOutput> }>();

function parseJson<T>(value: T | string): T | null {
  if (typeof value !== "string") return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function qualityKey(quality: string): string | null {
  const value = quality.toLowerCase();
  if (value.includes("2160") || value.includes("4k") || value.includes("uhd")) return "4k";
  if (value.includes("1080") || value.includes("fhd")) return "1080";
  if (value.includes("720")) return "720";
  if (value.includes("480")) return "480";
  if (value.includes("360")) return "360";
  return null;
}

function mixMovyValue(value: number): number {
  let mixed = value >>> 0;
  mixed ^= mixed >>> 16;
  mixed = Math.imul(mixed, 2246822507) >>> 0;
  mixed ^= mixed >>> 13;
  mixed = Math.imul(mixed, 3266489909) >>> 0;
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

function rotateMovyValue(value: number, shift: number): number {
  const amount = shift & 31;
  if (amount === 0) return value >>> 0;
  return ((value << amount) | (value >>> (32 - amount))) >>> 0;
}

/** Movy encrypts its source lists with its "mvm1" stream cipher. */
function decodeMovyPayload(payload: string, seed: string, mediaId: number): string | null {
  try {
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const data = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) data[index] = binary.charCodeAt(index);

    let fnv = 2166136261;
    for (let index = 0; index < seed.length; index += 1) {
      fnv = Math.imul(fnv ^ seed.charCodeAt(index), 16777619) >>> 0;
    }
    const state = new Uint32Array(61);
    const used = new Uint8Array(61);
    let n = mixMovyValue((mixMovyValue(fnv) ^ mixMovyValue(((mediaId >>> 0) ^ 2654435769) >>> 0)) >>> 0) >>> 0;
    for (let index = 0; index < 8; index += 1) {
      const slot = n % 61;
      n = rotateMovyValue((n + 2654435769) >>> 0, 7 + (7 & index));
      state[slot] = (n ^ mixMovyValue(n)) >>> 0;
      used[slot] = 1;
      n = mixMovyValue((n + slot) >>> 0);
    }
    let accumulator = mixMovyValue(2779096485 ^ n) >>> 0;
    let counter = 0;
    for (let offset = 0; offset < data.length; ) {
      const slot = accumulator % 61;
      const negativeInput = used[slot] ? -1 : 0;
      const stateValue = state[slot] >>> 0;
      const counterValue = Math.imul(2654435769, counter + 1) >>> 0;
      const mixed = (stateValue ^ counterValue) >>> 0;
      let next = (((accumulator ^ mixed) >>> 0) | ((accumulator & mixed & negativeInput) >>> 0)) >>> 0;
      next =
        (rotateMovyValue((next + accumulator) >>> 0, 31 & slot) ^
          rotateMovyValue(accumulator, 31 & Math.imul(slot, 7))) >>>
        0;
      accumulator = mixMovyValue((next + 2654435769) >>> 0);
      state[slot] = accumulator >>> 0;
      used[slot] = 1;
      const word = accumulator >>> 0;
      counter += 1;
      data[offset++] ^= 255 & word;
      if (offset < data.length) data[offset++] ^= (word >>> 8) & 255;
      if (offset < data.length) data[offset++] ^= (word >>> 16) & 255;
      if (offset < data.length) data[offset++] ^= (word >>> 24) & 255;
    }
    if (data[0] !== 109 || data[1] !== 118 || data[2] !== 109 || data[3] !== 49) return null;
    return new TextDecoder().decode(data.subarray(4));
  } catch {
    return null;
  }
}

const movyApiHeaders = {
  Origin: MOVY_ORIGIN,
  Referer: `${MOVY_ORIGIN}/`,
  "User-Agent": BROWSER_UA,
};

function isEnglishRow(row: DownloadRow): boolean {
  if (!Array.isArray(row.languages) || row.languages.length === 0) return true;
  return row.languages.some((language) => {
    const value = String(language ?? "").trim().toLowerCase();
    return value === "en" || value === "eng" || value.includes("english");
  });
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("7Movies timed out")), requestTimeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function fetchSevenMoviesJson<T>(ctx: ScrapeContext, url: string, referer: string): Promise<T | null> {
  try {
    const response = await withTimeout(
      ctx.proxiedFetcher<T | string>(url, {
        headers: { Accept: "application/json", Referer: referer, "User-Agent": BROWSER_UA },
      }),
    );
    return parseJson<T>(response);
  } catch {
    return null;
  }
}

async function scrapeSevenMovies(ctx: ScrapeContext): Promise<SourcererOutput> {
  const media = ctx.media;
  const isShow = media.type === "show";
  const type = isShow ? "tv" : "movie";
  const query = new URLSearchParams({ type, id: String(media.tmdbId) });
  if (isShow) {
    query.set("season", String(media.season.number));
    query.set("episode", String(media.episode.number));
  }
  const referer = `${SEVEN_MOVIES_ORIGIN}/${type}/${media.tmdbId}/watch`;
  ctx.progress(20);
  const list = await fetchSevenMoviesJson<{ rows?: DownloadRow[] }>(
    ctx,
    `${SEVEN_MOVIES_ORIGIN}/api/downloads?${query.toString()}`,
    referer,
  );
  const rows = Array.isArray(list?.rows) ? list.rows : [];
  const picks = new Map<string, DownloadRow>();
  rows.forEach((row) => {
    if (!row || typeof row.token !== "string" || !row.token.trim()) return;
    if (!isEnglishRow(row)) return;
    const file = typeof row.file === "string" ? row.file.toLowerCase() : "";
    if (file.endsWith(".mkv")) return;
    const key = qualityKey(String(row.quality ?? ""));
    if (!key) return;
    const previous = picks.get(key);
    if (!previous || Number(row.bytes) > Number(previous.bytes)) picks.set(key, row);
  });
  if (picks.size === 0) throw new Error("No streams found");

  ctx.progress(55);
  const qualities: Record<string, { type: "mp4"; url: string }> = {};
  const entries = [...picks.entries()].sort((a, b) => (qualityRank[b[0]] ?? 0) - (qualityRank[a[0]] ?? 0)).slice(0, 3);
  for (const [key, row] of entries) {
    const resolved = await fetchSevenMoviesJson<{ url?: string }>(
      ctx,
      `${SEVEN_MOVIES_ORIGIN}/api/downloads/file?t=${encodeURIComponent(String(row.token))}`,
      referer,
    );
    const url = typeof resolved?.url === "string" ? resolved.url.trim() : "";
    if (!/^https?:\/\//i.test(url) || /\.mkv(?:\?|$)/i.test(url)) continue;
    qualities[key] = {
      type: "mp4",
      url: makeProxyUrl(url, { referer: `${SEVEN_MOVIES_ORIGIN}/`, "user-agent": MEDIA_UA }),
    };
  }
  if (Object.keys(qualities).length === 0) throw new Error("No streams found");

  ctx.progress(100);
  return {
    embeds: [],
    stream: [
      {
        id: "primary",
        type: "file",
        qualities,
        flags: [],
        captions: [],
      } as unknown as Stream,
    ],
  };
}

function cachedSevenMovies(ctx: ScrapeContext): Promise<SourcererOutput> {
  const media = ctx.media;
  const key = media.type === "show" ? `${media.tmdbId}:${media.season.number}:${media.episode.number}` : String(media.tmdbId);
  const cached = lookupCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.pending;
  const pending = scrapeSevenMovies(ctx);
  lookupCache.set(key, { expiresAt: Date.now() + cacheTtlMs, pending });
  pending.catch(() => lookupCache.delete(key));
  return pending;
}

async function fetchMovySources(
  ctx: ScrapeContext,
  server: string,
  params: URLSearchParams,
  mediaId: number,
  seed: string,
): Promise<MovySourcesResponse | null> {
  try {
    const query = new URLSearchParams(params);
    query.set("enc", "2");
    query.set("seed", seed);
    const response = await withTimeout(
      ctx.proxiedFetcher<string | MovySourcesResponse>(`${MOVY_API}/${server}/sources?${query.toString()}`, {
        headers: movyApiHeaders,
      }),
    );
    if (typeof response !== "string") return response;
    const decoded = decodeMovyPayload(response.trim(), seed, mediaId);
    return decoded ? parseJson<MovySourcesResponse>(decoded) : null;
  } catch {
    return null;
  }
}

function movyPlaylistUrl(data: MovySourcesResponse): string | null {
  if (typeof data.playlist === "string" && /^https?:\/\//i.test(data.playlist)) return data.playlist;
  const sources = (Array.isArray(data.sources) ? data.sources : [])
    .filter((source): source is { quality?: unknown; url: string } => typeof source?.url === "string" && /^https?:\/\//i.test(source.url))
    .sort((a, b) => {
      const left = qualityRank[qualityKey(String(a.quality ?? "")) ?? "unknown"] ?? 10;
      const right = qualityRank[qualityKey(String(b.quality ?? "")) ?? "unknown"] ?? 10;
      return right - left;
    });
  return sources[0]?.url ?? null;
}

async function fetchMovySubtitles(ctx: ScrapeContext): Promise<Stream["captions"]> {
  const media = ctx.media;
  try {
    const query = new URLSearchParams({ id: String(media.tmdbId) });
    if (media.type === "show") {
      query.set("season", String(media.season.number));
      query.set("episode", String(media.episode.number));
    }
    const response = await withTimeout(
      ctx.proxiedFetcher<unknown>(`${MOVY_SUBS_API}?${query.toString()}`, {
        headers: { "User-Agent": BROWSER_UA, Referer: `${MOVY_ORIGIN}/` },
      }),
    );
    const parsed = typeof response === "string" ? parseJson<unknown>(response) : response;
    const items = Array.isArray(parsed) ? parsed : [];
    const captions: Stream["captions"] = [];
    for (const item of items) {
      const entry = item as { url?: unknown; language?: unknown; display?: unknown };
      if (typeof entry.url !== "string" || !entry.url) continue;
      const language = String(entry.language ?? "").trim().toLowerCase();
      const display = String(entry.display ?? "").trim().toLowerCase();
      const isEnglish = language === "en" || language.startsWith("en-") || language === "eng" || display.includes("english");
      if (!isEnglish) continue;
      const url = makeProxyUrl(entry.url, { referer: `${MOVY_ORIGIN}/`, "user-agent": BROWSER_UA });
      if (captions.some((caption) => caption.url === url)) continue;
      captions.push({
        id: `movy-en-${captions.length}`,
        type: "srt",
        url,
        language: "en",
        hasCorsRestrictions: false,
      });
      if (captions.length >= 3) break;
    }
    return captions;
  } catch {
    return [];
  }
}

async function scrapeMovy(ctx: ScrapeContext): Promise<SourcererOutput> {
  const media = ctx.media;
  const isShow = media.type === "show";
  ctx.progress(15);
  let seed = "";
  try {
    const response = await withTimeout(
      ctx.proxiedFetcher<{ seed?: string } | string>(`${MOVY_API}/seed?mediaId=${encodeURIComponent(media.tmdbId)}`, {
        headers: movyApiHeaders,
      }),
    );
    const parsed = typeof response === "string" ? parseJson<{ seed?: string }>(response) : response;
    seed = typeof parsed?.seed === "string" ? parsed.seed : "";
  } catch {
    seed = "";
  }
  if (!seed) throw new Error("Movy seed unavailable");

  const params = new URLSearchParams({
    title: media.title,
    mediaType: media.type,
    year: String(media.releaseYear ?? ""),
    totalSeasons: isShow ? String(media.season.number) : "0",
    episodeId: isShow ? String(media.episode.number) : "1",
    seasonId: isShow ? String(media.season.number) : "1",
    tmdbId: String(media.tmdbId),
  });

  ctx.progress(35);
  const mediaId = Number(media.tmdbId);
  const collect = async (servers: string[]) =>
    (await Promise.all(servers.map((server) => fetchMovySources(ctx, server, params, mediaId, seed)))).filter(
      (data): data is MovySourcesResponse => !!data,
    );
  let results = await collect(MOVY_PRIMARY_SERVERS);
  if (results.length === 0) {
    ctx.progress(55);
    results = await collect(MOVY_FALLBACK_SERVERS);
  }
  const playlists: string[] = [];
  results.forEach((data) => {
    const playlist = movyPlaylistUrl(data);
    if (playlist && !playlists.includes(playlist)) playlists.push(playlist);
  });
  if (playlists.length === 0) throw new Error("No streams found");

  ctx.progress(75);
  const captions = await fetchMovySubtitles(ctx);
  const streamParams = {
    referer: `${MOVY_ORIGIN}/`,
    origin: MOVY_ORIGIN,
    "user-agent": MEDIA_UA,
    rewrite: "m3u8",
  };
  const streams = playlists.map((playlist, index) => ({
    id: index === 0 ? "primary" : `mirror-${index}`,
    type: "hls",
    playlist: makeProxyUrl(playlist, streamParams),
    flags: [],
    captions,
  })) as unknown as Stream[];
  ctx.progress(100);
  return { embeds: [], stream: streams };
}

function cachedMovy(ctx: ScrapeContext): Promise<SourcererOutput> {
  const media = ctx.media;
  const key =
    media.type === "show"
      ? `movy:${media.tmdbId}:${media.season.number}:${media.episode.number}`
      : `movy:${media.tmdbId}`;
  const cached = lookupCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.pending;
  const pending = scrapeMovy(ctx);
  lookupCache.set(key, { expiresAt: Date.now() + cacheTtlMs, pending });
  pending.catch(() => lookupCache.delete(key));
  return pending;
}

const VIDEASY_API = "https://api.videasy.net";
const VIDEASY_DECRYPT_API = "https://enc-dec.app/api/dec-videasy";
const VIDEASY_PLAYER_ORIGIN = "https://player.videasy.net";
const VIDEASY_SERVERS = ["myflixerzupcloud", "1movies", "primesrcme"];

type VideasySource = { url?: unknown; quality?: unknown; language?: unknown };
type VideasyPayload = {
  sources?: VideasySource[];
  subtitles?: Array<{ url?: unknown; language?: unknown; label?: unknown }>;
};

async function fetchVideasyServer(ctx: ScrapeContext, server: string): Promise<VideasyPayload | null> {
  const media = ctx.media;
  // Videasy's API expects its title parameter encoded twice.
  const title = encodeURIComponent(encodeURIComponent(media.title).replace(/\+/g, "%20"));
  const params: Array<[string, string]> = [
    ["title", title],
    ["mediaType", media.type],
    ["year", String(media.releaseYear ?? "")],
    ["tmdbId", String(media.tmdbId)],
    ["imdbId", String((media as { imdbId?: string }).imdbId ?? "")],
  ];
  if (media.type === "show") {
    params.push(["seasonId", String(media.season.number)], ["episodeId", String(media.episode.number)]);
  }
  const query = params.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&");
  try {
    const encrypted = await withTimeout(
      ctx.proxiedFetcher<string>(`${VIDEASY_API}/${server}/sources-with-title?${query}`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
    );
    if (typeof encrypted !== "string" || !encrypted.trim()) return null;
    const decrypted = await withTimeout(
      ctx.proxiedFetcher<{ result?: string | VideasyPayload } | string>(VIDEASY_DECRYPT_API, {
        method: "POST",
        body: { text: encrypted, id: String(media.tmdbId) },
        headers: { "Content-Type": "application/json", Accept: "application/json" },
      }),
    );
    const parsed = typeof decrypted === "string" ? parseJson<{ result?: string | VideasyPayload }>(decrypted) : decrypted;
    const result = typeof parsed?.result === "string" ? parseJson<VideasyPayload>(parsed.result) : parsed?.result;
    return result && typeof result === "object" ? result : null;
  } catch {
    return null;
  }
}

async function scrapeVideasy(ctx: ScrapeContext): Promise<SourcererOutput> {
  ctx.progress(20);
  const payloads = (
    await Promise.all(VIDEASY_SERVERS.map((server) => fetchVideasyServer(ctx, server)))
  ).filter((payload): payload is VideasyPayload => !!payload);
  if (payloads.length === 0) throw new Error("No streams found");

  ctx.progress(65);
  const playbackParams = {
    referer: `${VIDEASY_API}/`,
    origin: VIDEASY_PLAYER_ORIGIN,
    "user-agent": BROWSER_UA,
  };
  const streams: Stream[] = [];
  const seen = new Set<string>();
  const captions: Stream["captions"] = [];
  for (const payload of payloads) {
    for (const subtitle of payload.subtitles ?? []) {
      if (typeof subtitle?.url !== "string" || !subtitle.url) continue;
      const language = String(subtitle.language ?? "").trim().toLowerCase();
      const label = String(subtitle.label ?? "").trim().toLowerCase();
      if (!(language === "en" || language.startsWith("en-") || language === "eng" || label.includes("english"))) continue;
      const url = makeProxyUrl(subtitle.url, playbackParams);
      if (captions.some((caption) => caption.url === url)) continue;
      captions.push({
        id: `videasy-en-${captions.length}`,
        type: /\.vtt(?:\?|$)/i.test(subtitle.url) ? "vtt" : "srt",
        url,
        language: "en",
        hasCorsRestrictions: false,
      });
      if (captions.length >= 3) break;
    }

    const sources = (payload.sources ?? [])
      .filter((source): source is { url: string; quality?: unknown } => typeof source?.url === "string" && /^https?:\/\//i.test(source.url))
      .sort((a, b) => {
        const left = qualityRank[qualityKey(String(a.quality ?? "")) ?? "unknown"] ?? 10;
        const right = qualityRank[qualityKey(String(b.quality ?? "")) ?? "unknown"] ?? 10;
        return right - left;
      });
    const best = sources[0];
    if (!best || seen.has(best.url)) continue;
    seen.add(best.url);
    const id = streams.length === 0 ? "primary" : `mirror-${streams.length}`;
    const isHls = /\.m3u8(?:\?|$)/i.test(best.url);
    if (isHls) {
      streams.push({
        id,
        type: "hls",
        playlist: makeProxyUrl(best.url, { ...playbackParams, rewrite: "m3u8" }),
        flags: [],
        captions,
      } as unknown as Stream);
    } else {
      const quality = qualityKey(String(best.quality ?? "")) ?? "unknown";
      streams.push({
        id,
        type: "file",
        qualities: { [quality]: { type: "mp4", url: makeProxyUrl(best.url, playbackParams) } },
        flags: [],
        captions,
      } as unknown as Stream);
    }
  }
  if (streams.length === 0) throw new Error("No streams found");
  ctx.progress(100);
  return { embeds: [], stream: streams };
}

function cachedVideasy(ctx: ScrapeContext): Promise<SourcererOutput> {
  const media = ctx.media;
  const key =
    media.type === "show"
      ? `videasy:${media.tmdbId}:${media.season.number}:${media.episode.number}`
      : `videasy:${media.tmdbId}`;
  const cached = lookupCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.pending;
  const pending = scrapeVideasy(ctx);
  lookupCache.set(key, { expiresAt: Date.now() + cacheTtlMs, pending });
  pending.catch(() => lookupCache.delete(key));
  return pending;
}

export function makeFmhySources(): BuiltinSource[] {
  return [
    {
      id: "7movies",
      name: "7Movies",
      rank: 0,
      type: "source",
      disabled: false,
      flags: [],
      mediaTypes: ["movie", "show"],
      scrapeMovie: (ctx: MovieScrapeContext) => cachedSevenMovies(ctx),
      scrapeShow: (ctx: ShowScrapeContext) => cachedSevenMovies(ctx),
    } as unknown as BuiltinSource,
    {
      id: "movy",
      name: "Movy",
      rank: 0,
      type: "source",
      disabled: false,
      flags: [],
      mediaTypes: ["movie", "show"],
      scrapeMovie: (ctx: MovieScrapeContext) => cachedMovy(ctx),
      scrapeShow: (ctx: ShowScrapeContext) => cachedMovy(ctx),
    } as unknown as BuiltinSource,
    {
      id: "videasy",
      name: "Videasy",
      rank: 0,
      type: "source",
      disabled: false,
      flags: [],
      mediaTypes: ["movie", "show"],
      scrapeMovie: (ctx: MovieScrapeContext) => cachedVideasy(ctx),
      scrapeShow: (ctx: ShowScrapeContext) => cachedVideasy(ctx),
    } as unknown as BuiltinSource,
  ];
}
