import { flags, getBuiltinSources, NotFoundError } from "@movie-web/providers";
import type { SourcererOutput, Stream } from "@movie-web/providers";

import { makeProxyUrl } from "@/backend/providers/proxyUrl";
import { isEnglishSubtitleLanguage } from "@/backend/providers/subtitles";
import { makeCommunitySources } from "@/backend/providers/communitySources";
import { makeFmhySources } from "@/backend/providers/fmhySources";

type BuiltinSource = ReturnType<typeof getBuiltinSources>[number];
type MovieScrapeContext = Parameters<NonNullable<BuiltinSource["scrapeMovie"]>>[0];
type ShowScrapeContext = Parameters<NonNullable<BuiltinSource["scrapeShow"]>>[0];
type ScrapeContext = MovieScrapeContext | ShowScrapeContext;

type ExtraSource = {
  id: string;
  name: string;
  rank: number;
  type: "source";
  disabled: false;
  flags: Array<typeof flags.CORS_ALLOWED>;
  mediaTypes: Array<"movie" | "show">;
  scrapeMovie?: (ctx: MovieScrapeContext) => Promise<SourcererOutput>;
  scrapeShow?: (ctx: ShowScrapeContext) => Promise<SourcererOutput>;
};

// Ranks are filled in by getLocalSources so new sources always get a free slot.
const EXTRA_SOURCE_RANK = 0;

function parseJson<T>(value: T | string): T {
  return typeof value === "string" ? (JSON.parse(value) as T) : value;
}

function textEncoder() {
  return new TextEncoder();
}

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function hexToBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = parseInt(value.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

function randomNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function decryptAesGcm(data: Uint8Array, keyBytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("AES-GCM unavailable");
  const key = await subtle.importKey("raw", keyBytes as unknown as BufferSource, { name: "AES-GCM" }, false, ["decrypt"]);
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: data.slice(0, 12) as unknown as BufferSource },
    key,
    data.slice(12) as unknown as BufferSource,
  );
  return new TextDecoder().decode(plain);
}

function qualityKey(quality: string): string {
  const value = quality.toLowerCase();
  if (value.includes("2160") || value.includes("4k")) return "4k";
  if (value.includes("1080")) return "1080";
  if (value.includes("720")) return "720";
  if (value.includes("480")) return "480";
  if (value.includes("360")) return "360";
  return "unknown";
}

function proxyParams(headers: Record<string, string> | undefined): Record<string, string> {
  const params: Record<string, string> = {};
  if (!headers) return params;
  for (const [key, value] of Object.entries(headers)) {
    if (!value) continue;
    const name = key.toLowerCase();
    if (name === "referer") params.referer = value;
    else if (name === "origin") params.origin = value;
    else if (name === "user-agent") params["user-agent"] = value;
    else if (name === "cookie") params.cookie = value;
  }
  return params;
}

function makeStreamFromUrl(
  url: string,
  options: {
    referer?: string;
    origin?: string;
    language?: string;
    typeHint?: string;
    headers?: Record<string, string>;
    quality?: string;
  },
): Stream {
  if (!/^https?:\/\//i.test(url)) throw new NotFoundError("No streams found");
  const isHls = /\.m3u8(?:\?|$)/i.test(url) || /hls|mpegurl/i.test(options.typeHint ?? "");
  const params: Record<string, string> = {
    ...proxyParams(options.headers),
    ...(options.referer ? { referer: options.referer } : {}),
    ...(options.origin ? { origin: options.origin } : {}),
  };
  const english = !!options.language && isEnglishSubtitleLanguage(options.language);
  if (isHls) {
    return {
      id: "primary",
      type: "hls",
      playlist: makeProxyUrl(url, { ...params, rewrite: "m3u8" }),
      flags: [flags.CORS_ALLOWED],
      captions: [],
      ...(english ? { audioLanguage: "en" } : {}),
    } as Stream;
  }
  const key = qualityKey(options.quality ?? "unknown");
  return {
    id: "primary",
    type: "file",
    qualities: { [key]: { type: "mp4", url: makeProxyUrl(url, params) } },
    flags: [flags.CORS_ALLOWED],
    captions: [],
    ...(english ? { audioLanguage: "en" } : {}),
  } as unknown as Stream;
}

function makeSource(
  id: string,
  name: string,
  mediaTypes: Array<"movie" | "show">,
  scrape: (ctx: ScrapeContext) => Promise<SourcererOutput>,
): ExtraSource {
  return {
    id,
    name,
    rank: EXTRA_SOURCE_RANK,
    type: "source",
    disabled: false,
    flags: [flags.CORS_ALLOWED],
    mediaTypes,
    scrapeMovie: mediaTypes.includes("movie") ? (ctx) => scrape(ctx) : undefined,
    scrapeShow: mediaTypes.includes("show") ? (ctx) => scrape(ctx) : undefined,
  };
}

// ---------------------------------------------------------------------------
// Vidrock: one source per provider server, each URL encrypted with a fixed
// AES-GCM key in the player bundle.
// ---------------------------------------------------------------------------

const vidrockOrigin = "https://vidrock.net";
const vidrockAesKey = "7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f";
const vidrockProviders = [
  "Atlas",
  "Nova",
  "Astra",
  "Lyra",
  "Elara",
  "Vega",
  "Aether",
  "Solara",
  "Altair",
  "Cyra",
  "Seren",
  "Aeris",
  "Vela",
] as const;

type VidrockEntry = { url?: string; language?: string; type?: string };

const vidrockLanguageVariants: Array<{ provider: string; language: string }> = [
  { provider: "Astra", language: "English" },
  { provider: "Atlas", language: "English" },
  { provider: "Lyra", language: "English" },
  { provider: "Nova", language: "English" },
];

const vidrockExtraEntries: string[] = [];

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const vidrockPayloadCache = new Map<
  string,
  { expiresAt: number; payload?: Record<string, VidrockEntry>; pending?: Promise<Record<string, VidrockEntry>> }
>();
const extraCacheTtlMs = 5 * 60_000;

async function loadVidrockPayload(ctx: ScrapeContext, path: string): Promise<Record<string, VidrockEntry>> {
  const cacheKey = `${ctx.media.type}:${ctx.media.tmdbId}:${path}`;
  const cached = vidrockPayloadCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    if (cached.payload) return cached.payload;
    if (cached.pending) return cached.pending;
  }
  const pending = (async () => {
    const response = await ctx.proxiedFetcher<Record<string, VidrockEntry> | string>(`${vidrockOrigin}${path}`, {
      headers: { Referer: `${vidrockOrigin}/`, Origin: vidrockOrigin },
    });
    const payload = parseJson<Record<string, VidrockEntry>>(response);
    if (!payload || typeof payload !== "object") throw new NotFoundError("No streams found");
    return payload;
  })();
  vidrockPayloadCache.set(cacheKey, { expiresAt: Date.now() + extraCacheTtlMs, pending });
  try {
    const payload = await pending;
    vidrockPayloadCache.set(cacheKey, { expiresAt: Date.now() + extraCacheTtlMs, payload });
    return payload;
  } catch (error) {
    vidrockPayloadCache.delete(cacheKey);
    throw error;
  }
}

async function scrapeVidrock(ctx: ScrapeContext, provider: string, expectedLanguage?: string): Promise<SourcererOutput> {
  const media = ctx.media;
  const path =
    media.type === "show"
      ? `/api/tv/${encodeURIComponent(media.tmdbId)}/${media.season.number}/${media.episode.number}`
      : `/api/movie/${encodeURIComponent(media.tmdbId)}`;
  ctx.progress(20);
  const payload = await loadVidrockPayload(ctx, path);
  const entry = payload?.[provider];
  if (!entry || typeof entry.url !== "string" || !entry.url) throw new NotFoundError("No streams found");
  if (expectedLanguage) {
    const entryLanguage = (entry.language ?? "").trim().toLowerCase();
    const expected = expectedLanguage.trim().toLowerCase();
    if (entryLanguage !== expected) throw new NotFoundError("Audio language not available");
  }

  ctx.progress(60);
  let url: string;
  try {
    url = (await decryptAesGcm(base64UrlToBytes(entry.url), hexToBytes(vidrockAesKey))).replace(/\0+$/, "");
  } catch {
    throw new NotFoundError("No streams found");
  }
  if (!/^https?:\/\//i.test(url)) throw new NotFoundError("No streams found");

  ctx.progress(100);
  return {
    embeds: [],
    stream: [
      makeStreamFromUrl(url, {
        referer: `${vidrockOrigin}/`,
        origin: vidrockOrigin,
        language: entry.language,
        typeHint: entry.type,
      }),
    ],
  };
}

function makeVidrockSources(): ExtraSource[] {
  const generic = vidrockProviders.map((provider) =>
    makeSource(`vidrock-${provider.toLowerCase()}`, `VidRock · ${provider}`, ["movie", "show"], (ctx) =>
      scrapeVidrock(ctx, provider),
    ),
  );
  const languagePinned = vidrockLanguageVariants.map(({ provider, language }) =>
    makeSource(
      `vidrock-${provider.toLowerCase()}-${slugify(language)}`,
      `VidRock · ${provider} (${language})`,
      ["movie", "show"],
      (ctx) => scrapeVidrock(ctx, provider, language),
    ),
  );
  const extraEntries = vidrockExtraEntries.map((entry) =>
    makeSource(`vidrock-${slugify(entry)}`, `VidRock · ${entry}`, ["movie", "show"], (ctx) =>
      scrapeVidrock(ctx, entry),
    ),
  );
  return [...generic, ...languagePinned, ...extraEntries];
}

// ---------------------------------------------------------------------------
// Vidnest: promox server endpoints with encrypted JSON replies.
// ---------------------------------------------------------------------------

const vidnestOrigin = "https://vidnest.fun";
const vidnestApiBase = "https://promox.vidnest.fun";
const vidnestPassphrase = "K3p8vQ2mX9rL5wZ0fN7bG1sH4tJ6dC9_y8S3wM1nQ5pL2";
type VidnestStreamEntry = { url?: string; file?: string; quality?: string; type?: string; language?: string };
type VidnestResponse = {
  v?: number;
  d?: string;
  n?: string;
  url?: string;
  type?: string;
  language?: string;
  quality?: string;
  sources?: VidnestStreamEntry[];
  streams?: VidnestStreamEntry[];
};

async function decryptVidnest(payload: VidnestResponse): Promise<VidnestResponse | string> {
  if (!(payload && payload.v === 2 && typeof payload.d === "string" && typeof payload.n === "string")) {
    return payload as VidnestResponse;
  }
  const digestInput = `${payload.n}|${vidnestPassphrase}`;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("AES-GCM unavailable");
  const keyBytes = await subtle.digest("SHA-256", textEncoder().encode(digestInput) as unknown as BufferSource);
  const text = await decryptAesGcm(base64UrlToBytes(payload.d), new Uint8Array(keyBytes));
  try {
    return JSON.parse(text) as VidnestResponse;
  } catch {
    return text;
  }
}

const vidnestServers = [
  { id: "vidnest-beta", name: "VidNest · FlixHQ", path: "flixhq", embed: "" },
  { id: "vidnest-alfa", name: "VidNest · Alfa", path: "primesrc", embed: "?embed=voe" },
  { id: "vidnest-prime", name: "VidNest · Prime", path: "primesrc", embed: "?embed=luluvdoo" },
] as const;

async function scrapeVidnest(ctx: ScrapeContext, path: string, embed: string): Promise<SourcererOutput> {
  const media = ctx.media;
  const mediaPath =
    media.type === "show"
      ? `/${path}/tv/${encodeURIComponent(media.tmdbId)}/${media.season.number}/${media.episode.number}`
      : `/${path}/movie/${encodeURIComponent(media.tmdbId)}`;
  ctx.progress(20);
  let data: VidnestResponse | null = null;
  let lastError: unknown;
  for (let attempt = 0; attempt < 2 && !data; attempt += 1) {
    try {
      const url = `${vidnestApiBase}${mediaPath}${embed}${embed ? "&" : "?"}_n=${encodeURIComponent(randomNonce())}`;
      const response = await ctx.proxiedFetcher<VidnestResponse | string>(url, {
        headers: { Referer: `${vidnestOrigin}/`, Origin: vidnestOrigin },
      });
      const parsed = parseJson<VidnestResponse>(response);
      if (!parsed || typeof parsed !== "object") throw new Error("Unexpected VidNest reply");
      const decoded = await decryptVidnest(parsed);
      data = typeof decoded === "string" ? (JSON.parse(decoded) as VidnestResponse) : decoded;
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  if (!data) {
    if (lastError instanceof NotFoundError) throw lastError;
    throw new NotFoundError("No streams found");
  }

  const entries: VidnestStreamEntry[] = [];
  if (typeof data.url === "string" && data.url) {
    entries.push({ url: data.url, type: data.type, language: data.language, quality: data.quality });
  }
  for (const entry of [...(data.sources ?? []), ...(data.streams ?? [])]) {
    if (entry && typeof entry.url === "string" && entry.url) entries.push(entry);
  }
  if (entries.length === 0) throw new NotFoundError("No streams found");

  ctx.progress(75);
  const streams = entries.map((entry, index) => {
    const stream = makeStreamFromUrl(entry.url as string, {
      referer: `${vidnestOrigin}/`,
      language: entry.language,
      typeHint: entry.type ?? "hls",
      quality: entry.quality,
    });
    return { ...stream, id: index === 0 ? "primary" : `mirror-${index}` };
  });
  ctx.progress(100);
  return { embeds: [], stream: streams };
}

function makeVidnestSources(): ExtraSource[] {
  return vidnestServers.map((server) =>
    makeSource(server.id, server.name, ["movie", "show"], (ctx) => scrapeVidnest(ctx, server.path, server.embed)),
  );
}

// ---------------------------------------------------------------------------
// VidPrime (vidora API): per-server sources selected by source key.
// ---------------------------------------------------------------------------

const vidprimeOrigin = "https://vidprime.top";
const vidprimePlayerKey = "f3b72e73c80c9a996574379798703796a1936efa3516a7105cb0e43048b46b5a";
const vidprimeServers = [
  { id: "vidprime-quasar", key: "w7dn", name: "VidPrime · Quasar" },
  { id: "vidprime-echo", key: "vjej", name: "VidPrime · Echo" },
  { id: "vidprime-pulse", key: "h5kq", name: "VidPrime · Pulse" },
  { id: "vidprime-nimbus", key: "x9pv", name: "VidPrime · Nimbus" },
  { id: "vidprime-vortex", key: "p9fx", name: "VidPrime · Vortex" },
  { id: "vidprime-ember", key: "b4tz", name: "VidPrime · Ember" },
  { id: "vidprime-drift", key: "c7hw", name: "VidPrime · Drift" },
  { id: "vidprime-flare", key: "d2lx", name: "VidPrime · Flare" },
] as const;
type VidprimeSource = { url?: string; quality?: string; type?: string; language?: string };

function unwrapVidprimeStreamUrl(rawUrl: string): { url: string; referer?: string; origin?: string } {
  try {
    const parsed = new URL(rawUrl);
    const inner = parsed.searchParams.get("url");
    if (parsed.hostname === "cd.lostareyou.lol" && inner && /^https?:\/\//i.test(inner)) {
      let referer: string | undefined;
      let origin: string | undefined;
      const data = parsed.searchParams.get("data");
      if (data) {
        try {
          const decoded = decodeURIComponent(escape(atob(data)));
          for (const part of decoded.split("|")) {
            const [key, ...rest] = part.split("=");
            const value = rest.join("=");
            if (key === "Referer") referer = value;
            if (key === "Origin") origin = value;
          }
        } catch {
          // Ignore malformed header metadata and use the default headers.
        }
      }
      return { url: inner, referer: referer || "https://vidrock.to/", origin: origin || "https://vidrock.top" };
    }
  } catch {
    // Not a wrapped URL.
  }
  return { url: rawUrl };
}

async function scrapeVidprime(ctx: ScrapeContext, sourceKey: string): Promise<SourcererOutput> {
  const media = ctx.media;
  const path =
    media.type === "show"
      ? `/v1/tv/${encodeURIComponent(media.tmdbId)}/${media.season.number}/${media.episode.number}`
      : `/v1/movie/${encodeURIComponent(media.tmdbId)}`;
  ctx.progress(20);
  let payload: { sources?: VidprimeSource[] } | null = null;
  let lastError: unknown;
  for (let attempt = 0; attempt < 2 && !payload; attempt += 1) {
    try {
      const response = await ctx.proxiedFetcher<{ sources?: VidprimeSource[] } | string>(
        `${vidprimeOrigin}/api/vidora${path}?source=${encodeURIComponent(sourceKey)}`,
        {
          headers: {
            "x-player-key": vidprimePlayerKey,
            Referer: `${vidprimeOrigin}/`,
            Origin: vidprimeOrigin,
          },
        },
      );
      const parsed = parseJson<{ sources?: VidprimeSource[] }>(response);
      if (!parsed || typeof parsed !== "object") throw new Error("Unexpected VidPrime reply");
      payload = parsed;
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  if (!payload) {
    if (lastError instanceof NotFoundError) throw lastError;
    throw new NotFoundError("No streams found");
  }
  const sources = (payload.sources ?? []).filter((entry) => entry && typeof entry.url === "string" && entry.url);
  if (sources.length === 0) throw new NotFoundError("No streams found");

  ctx.progress(80);
  const streams = sources.map((entry, index) => {
    const unwrapped = unwrapVidprimeStreamUrl(entry.url as string);
    const stream = makeStreamFromUrl(unwrapped.url, {
      referer: unwrapped.referer || `${vidprimeOrigin}/`,
      origin: unwrapped.origin || vidprimeOrigin,
      typeHint: entry.type,
      quality: entry.quality,
      language: entry.language,
    });
    return { ...stream, id: index === 0 ? "primary" : `mirror-${index}` };
  });
  ctx.progress(100);
  return { embeds: [], stream: streams };
}

function makeVidprimeSources(): ExtraSource[] {
  return vidprimeServers.map((server) =>
    makeSource(server.id, server.name, ["movie", "show"], (ctx) => scrapeVidprime(ctx, server.key)),
  );
}

// ---------------------------------------------------------------------------
// AniList mapping shared by the anime sources.
// ---------------------------------------------------------------------------

type AniListMatch = {
  id: number;
  idMal?: number;
  title?: { romaji?: string; english?: string };
  seasonYear?: number;
};

const aniListQuery =
  "query ($search: String) { Page(perPage: 10) { media(search: $search, type: ANIME) { id idMal title { romaji english } synonyms seasonYear format episodes } } }";

function normalizeAnimeTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const aniListMatchCache = new Map<string, { expiresAt: number; value: AniListMatch | null; pending?: Promise<AniListMatch | null> }>();

async function findAniListMatch(ctx: ScrapeContext): Promise<AniListMatch | null> {
  const media = ctx.media;
  const cacheKey = `${media.title.toLowerCase()}|${media.releaseYear ?? ""}`;
  const cached = aniListMatchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    if (cached.pending) return cached.pending;
    return cached.value;
  }
  const pending = (async () => {
    const response = await ctx.proxiedFetcher<{ data?: { Page?: { media?: AniListMatch[] } } } | string>(
      "https://graphql.anilist.co",
      {
        method: "POST",
        body: { query: aniListQuery, variables: { search: media.title } },
        headers: { "Content-Type": "application/json", Accept: "application/json" },
      },
    );
    const parsed = parseJson<{ data?: { Page?: { media?: AniListMatch[] } } }>(response);
    const candidates = parsed?.data?.Page?.media ?? [];
    if (candidates.length === 0) return null;
    const target = normalizeAnimeTitle(media.title);
    let best: { value: AniListMatch; score: number } | null = null;
    for (const candidate of candidates) {
      const titles = [candidate.title?.romaji, candidate.title?.english].filter((value): value is string => !!value);
      const names = titles.map(normalizeAnimeTitle);
      let score = 0;
      if (names.some((name) => name === target)) score += 100;
      else if (names.some((name) => name.includes(target) || target.includes(name))) score += 60;
      if (candidate.seasonYear && media.releaseYear) {
        const delta = Math.abs(candidate.seasonYear - media.releaseYear);
        if (delta === 0) score += 40;
        else if (delta <= 1) score += 15;
        else score -= 20;
      }
      if (!best || score > best.score) best = { value: candidate, score };
    }
    return best && best.score > 20 ? best.value : null;
  })();
  aniListMatchCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60_000, value: null, pending });
  try {
    const value = await pending;
    aniListMatchCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60_000, value });
    return value;
  } catch {
    aniListMatchCache.delete(cacheKey);
    throw new NotFoundError("No streams found");
  }
}

// ---------------------------------------------------------------------------
// Kurage: AniList-backed tRPC resolver with sub and dub sources.
// ---------------------------------------------------------------------------

type KurageServer = { label?: string; language?: string; sourceType?: string; url?: string };

async function scrapeKurage(ctx: ScrapeContext, language: "sub" | "dub"): Promise<SourcererOutput> {
  ctx.progress(10);
  const match = await findAniListMatch(ctx);
  if (!match) throw new NotFoundError("No streams found");
  const episode = ctx.media.type === "show" ? ctx.media.episode.number : 1;
  const input = { "0": { json: { animeId: match.id, episode, language } } };
  const url = `https://kurage.live/api/trpc/episodes.source?batch=1&input=${encodeURIComponent(JSON.stringify(input))}`;
  ctx.progress(40);
  const response = await ctx.proxiedFetcher<unknown>(url, {
    headers: {
      "trpc-accept": "application/json",
      "x-trpc-source": "nextjs-react",
      Referer: "https://kurage.live/",
      Origin: "https://kurage.live",
    },
  });
  const parsed = parseJson<unknown>(response);
  const batches = Array.isArray(parsed) ? parsed : [];
  const servers: KurageServer[] = [];
  const seen = new Set<string>();
  const addServer = (server: KurageServer | undefined) => {
    if (!server || typeof server.url !== "string" || !server.url || seen.has(server.url)) return;
    seen.add(server.url);
    servers.push(server);
  };
  for (const batch of batches) {
    const json = (batch as { result?: { data?: { json?: KurageServer & { servers?: KurageServer[] } } } })?.result?.data?.json;
    if (!json) continue;
    for (const server of json.servers ?? []) addServer(server);
    addServer({ url: json.url, language: json.language ?? language, sourceType: json.sourceType });
  }
  const chosen = servers.filter(
    (server) => !server.language || (typeof server.language === "string" && server.language.toLowerCase() === language),
  );
  const entries = chosen.length > 0 ? chosen : servers;
  if (entries.length === 0) throw new NotFoundError("No streams found");

  ctx.progress(80);
  const streams = entries.map((server, index) => {
    const rawUrl = (server.url as string).startsWith("/") ? `https://kurage.live${server.url}` : (server.url as string);
    const stream = makeStreamFromUrl(rawUrl, {
      referer: "https://kurage.live/",
      origin: "https://kurage.live",
      typeHint: server.sourceType,
      language: language === "dub" ? "english" : undefined,
    });
    return { ...stream, id: index === 0 ? "primary" : `mirror-${index}` };
  });
  ctx.progress(100);
  return { embeds: [], stream: streams };
}

function makeKurageSources(): ExtraSource[] {
  return [
    makeSource("kurage-dub", "Kurage · Dub", ["show"], (ctx) => scrapeKurage(ctx, "dub")),
  ];
}

// ---------------------------------------------------------------------------
// MegaPlay: anime HLS streams resolved through the MegaPlay file API.
// Retired: MegaPlay's file API answers Error Code 410 for every title, so the
// sources are left out of the catalogue until it is back.

async function scrapeMegaPlay(ctx: ScrapeContext, language: "sub" | "dub"): Promise<SourcererOutput> {
  ctx.progress(10);
  const match = await findAniListMatch(ctx);
  if (!match || !match.idMal) throw new NotFoundError("No streams found");
  const episode = ctx.media.type === "show" ? ctx.media.episode.number : 1;
  const pageUrl = `https://megaplay.buzz/stream/mal/${match.idMal}/${episode}/${language}`;
  const html = await ctx.proxiedFetcher<string | { file?: string }>(pageUrl, {
    headers: { Referer: pageUrl, Origin: "https://megaplay.buzz" },
  });
  const htmlText = typeof html === "string" ? html : "";
  const dataId = htmlText.match(/data-id=["']([^"']+)/)?.[1];
  if (!dataId) throw new NotFoundError("No streams found");

  ctx.progress(55);
  const apiUrl = `https://megaplay.buzz/stream/getSources?id=${encodeURIComponent(dataId)}&id=${encodeURIComponent(dataId)}`;
  const response = await ctx.proxiedFetcher<{ sources?: { file?: string } | Array<{ file?: string }> } | string>(apiUrl, {
    headers: {
      "X-Requested-With": "XMLHttpRequest",
      Referer: pageUrl,
      Origin: "https://megaplay.buzz",
    },
  });
  const payload = parseJson<{ sources?: { file?: string } | Array<{ file?: string }> }>(response);
  const sourcesField = payload?.sources;
  const file = Array.isArray(sourcesField) ? sourcesField[0]?.file : sourcesField?.file;
  if (typeof file !== "string" || !file) throw new NotFoundError("No streams found");

  ctx.progress(90);
  const stream = makeStreamFromUrl(file, {
    referer: "https://megaplay.buzz/",
    origin: "https://megaplay.buzz",
    language: language === "dub" ? "english" : undefined,
    typeHint: "hls",
  });
  ctx.progress(100);
  return { embeds: [], stream: [stream] };
}

function makeMegaPlaySources(): ExtraSource[] {
  return (["sub", "dub"] as const).map((language) =>
    makeSource(`megaplay-${language}`, `MegaPlay · ${language === "dub" ? "Dub" : "Sub"}`, ["show"], (ctx) =>
      scrapeMegaPlay(ctx, language),
    ),
  );
}

// ---------------------------------------------------------------------------
// Shared English episode matching used by the video sources.
// ---------------------------------------------------------------------------

function normalizeWords(value: string): string {
  return value
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeEpisodeTitle(value: string | undefined): string {
  if (!value) return "";
  return normalizeWords(value)
    .replace(/\b(full episode|official|video)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function episodeMarkers(value: string): Array<{ season: number; episode: number }> {
  const markers: Array<{ season: number; episode: number }> = [];
  const pattern = /\bs\s*(\d{1,2})\s*(?:e|ep\.?|episode)\s*(\d{1,2})\b/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value))) {
    markers.push({ season: Number(match[1]), episode: Number(match[2]) });
  }
  const longPattern = /\bseason\s+(\d{1,2})\s+episode\s+(\d{1,2})\b/gi;
  while ((match = longPattern.exec(value))) {
    markers.push({ season: Number(match[1]), episode: Number(match[2]) });
  }
  return markers;
}

type EpisodeMatchMedia = {
  title: string;
  type: "movie" | "show";
  season?: number;
  episode?: number;
  episodeTitle?: string;
};

type MatchCandidate = {
  title: string;
  duration?: number;
  description?: string;
  fromPlaylist?: boolean;
};

const episodeTitleStopWords = new Set(["the", "a", "an", "of", "and", "to", "in", "on", "for", "with", "at", "by"]);

function episodeTitleScore(candidateTitle: string, episodeTitle: string | undefined): number {
  const wanted = normalizeEpisodeTitle(episodeTitle);
  if (!wanted || wanted.length < 3) return 0;
  const haystack = normalizeWords(candidateTitle);
  if (haystack.includes(wanted)) return 90;
  const words = wanted.split(" ").filter((word) => word.length >= 4 && !episodeTitleStopWords.has(word));
  if (words.length === 0) return 0;
  const matched = words.filter((word) => haystack.includes(word)).length;
  const ratio = matched / words.length;
  if (ratio >= 0.75 && matched >= 1) return 45;
  return 0;
}

function scoreVideoMatch(candidate: MatchCandidate, media: EpisodeMatchMedia): number {
  const title = normalizeWords(candidate.title);
  const showTitle = normalizeWords(media.title);
  if (!title || !showTitle) return -1;
  if (media.type === "movie") {
    if (!title.includes(showTitle)) return -1;
    const bad = /\b(trailer|teaser|reaction|review|recap|interview|behind the scenes)\b/i.test(candidate.title);
    if (bad) return -1;
    if (candidate.duration && candidate.duration < 1800) return -1;
    let score = 50;
    if (candidate.duration && candidate.duration >= 2700) score += 25;
    return score;
  }
  if (!candidate.fromPlaylist && !title.includes(showTitle)) return -1;
  const season = media.season ?? 1;
  const episode = media.episode ?? 1;
  const markers = episodeMarkers(candidate.title);
  const exactMarker = markers.some((marker) => marker.season === season && marker.episode === episode);
  const wrongMarker = markers.length > 0 && !exactMarker;
  const titleScore = episodeTitleScore(candidate.title, media.episodeTitle);
  const fullTitleMatch = titleScore >= 90;
  // A marker for another episode is the wrong episode unless the title names
  // this one. With no marker at all, only the episode's own title qualifies —
  // otherwise any clip that mentions the show's name would play.
  if (wrongMarker && !fullTitleMatch) return -1;
  if (!exactMarker && !fullTitleMatch) return -1;
  // Videos from other channels often carry their own "S01E11" and mention the
  // show's name somewhere in the title (a news clip "S01E11: ... the wire ...").
  // An upload of this show either starts with its name or names the episode.
  const startsWithShow = title.startsWith(showTitle);
  if (exactMarker && !startsWithShow && !fullTitleMatch) return -1;
  let score = exactMarker ? 120 : 0;
  score += titleScore;
  if (wrongMarker) score -= 15;
  if (candidate.duration !== undefined) {
    // A TV episode runs at least about a quarter of an hour; a short news clip
    // or trailer with the show's name in it must not pass as an episode.
    if (candidate.duration < 900) return -1;
    if (candidate.duration <= 4500) score += 25;
    else if (candidate.duration > 6000) score -= 15;
  }
  if (/\b(full episode|official)\b/i.test(candidate.title)) score += 10;
  if (/\b(trailer|teaser|clip|reaction|review|recap|interview)\b/i.test(candidate.title)) score -= 35;
  return score;
}

function scrapeEpisodeTitle(media: ScrapeContext["media"]): string | undefined {
  if (media.type !== "show") return undefined;
  const title = (media.episode as { title?: unknown }).title;
  return typeof title === "string" ? title : undefined;
}

function mediaMatchInfo(media: ScrapeContext["media"]): EpisodeMatchMedia {
  if (media.type === "show") {
    return {
      title: media.title,
      type: "show",
      season: media.season.number,
      episode: media.episode.number,
      episodeTitle: scrapeEpisodeTitle(media),
    };
  }
  return { title: media.title, type: "movie" };
}

// ---------------------------------------------------------------------------
// VICE TV: official English-language network site with free full episodes.
// Show/search APIs catalogue every episode; the edge manifest is open HLS.
// ---------------------------------------------------------------------------

const viceTvOrigin = "https://www.vicetv.com";
const viceTvEdgeOrigin = "https://edge-api.vice.com";
const viceTvHeaders = {
  Referer: `${viceTvOrigin}/`,
  Origin: viceTvOrigin,
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
};

type ViceShow = { id?: string; title?: string; slug?: string };
type ViceSeason = { id?: string; season_number?: number | null; title?: string };
type ViceVideo = {
  id?: string;
  title?: string;
  duration?: number;
  episode?: { episode_number?: number; season?: { season_number?: number | null } };
};

function normalizedTitle(value: string | undefined): string {
  return normalizeWords(value ?? "");
}

async function fetchViceJson<T>(ctx: ScrapeContext, url: string): Promise<T> {
  let response: T | string;
  try {
    // The VICE API answers the browser directly with CORS; when that is not
    // available the app's proxy is the fallback.
    response = await ctx.fetcher<T | string>(url);
  } catch {
    response = await ctx.proxiedFetcher<T | string>(url, { headers: viceTvHeaders });
  }
  return parseJson<T>(response);
}

function pickViceShow(shows: ViceShow[], title: string): ViceShow | null {
  const wanted = normalizedTitle(title);
  if (!wanted) return null;
  return (
    shows.find((show) => normalizedTitle(show.title) === wanted) ??
    shows.find((show) => {
      const name = normalizedTitle(show.title);
      return !!name && (name.includes(wanted) || wanted.includes(name));
    }) ??
    null
  );
}

async function findViceShow(ctx: ScrapeContext, title: string): Promise<ViceShow> {
  const slug = slugify(title);
  if (slug) {
    try {
      const bySlug = await fetchViceJson<ViceShow[] | { data?: ViceShow[] }>(
        ctx,
        `${viceTvOrigin}/api/v1/shows?locale=en_us&slug=${encodeURIComponent(slug)}`,
      );
      const shows = Array.isArray(bySlug) ? bySlug : [];
      const show = pickViceShow(shows, title);
      if (show?.id) return show;
    } catch {
      // Fall through to the search endpoint.
    }
  }
  const search = await fetchViceJson<{ data?: { shows?: ViceShow[] } }>(
    ctx,
    `${viceTvOrigin}/api/v1/search?q=${encodeURIComponent(title)}&locale=en_us`,
  );
  const shows = Array.isArray(search?.data?.shows) ? search.data!.shows! : [];
  const show = pickViceShow(shows, title);
  if (!show?.id) throw new NotFoundError("Show not found");
  return show;
}

async function loadViceSeasonVideos(ctx: ScrapeContext, showId: string, seasonId: string): Promise<ViceVideo[]> {
  const videos: ViceVideo[] = [];
  for (let page = 1; page <= 4; page += 1) {
    const url =
      `${viceTvOrigin}/api/v1/videos?locale=en_us&show_id=${encodeURIComponent(showId)}` +
      `&video_type=full_length&season_id=${encodeURIComponent(seasonId)}&per_page=25&page=${page}`;
    const response = await fetchViceJson<ViceVideo[] | string>(ctx, url);
    const pageVideos = typeof response === "string" ? [] : Array.isArray(response) ? response : [];
    if (pageVideos.length === 0) break;
    videos.push(...pageVideos);
    if (pageVideos.length < 25) break;
  }
  return videos;
}

function viceEpisodeNumber(video: ViceVideo): number | null {
  const number = video.episode?.episode_number;
  return typeof number === "number" ? number : null;
}

function viceSeasonNumber(video: ViceVideo): number | null {
  const number = video.episode?.season?.season_number;
  return typeof number === "number" ? number : null;
}

function viceTitleMatches(video: ViceVideo, title: string | undefined): boolean {
  const wanted = normalizeEpisodeTitle(title);
  const name = normalizeEpisodeTitle(video.title);
  if (!wanted || wanted.length < 3) return false;
  return name === wanted || name.includes(wanted) || wanted.includes(name);
}

async function scrapeViceTv(ctx: ScrapeContext): Promise<SourcererOutput> {
  if (ctx.media.type !== "show") throw new NotFoundError("No streams found");
  const media = ctx.media;
  ctx.progress(10);
  const show = await findViceShow(ctx, media.title);

  ctx.progress(25);
  const seasonsResponse = await fetchViceJson<ViceSeason[] | { seasons?: ViceSeason[] }>(
    ctx,
    `${viceTvOrigin}/api/v1/seasons?locale=en_us&show_id=${encodeURIComponent(show.id as string)}`,
  );
  const seasons = Array.isArray(seasonsResponse) ? seasonsResponse : [];
  if (seasons.length === 0) throw new NotFoundError("No seasons found");

  const targetSeason = seasons.find((season) => season.season_number === media.season.number);
  const targetVideos = targetSeason?.id
    ? await loadViceSeasonVideos(ctx, show.id as string, targetSeason.id)
    : [];
  const episodeTitle = scrapeEpisodeTitle(media);
  const exactTarget =
    targetVideos.find(
      (video) =>
        viceEpisodeNumber(video) === media.episode.number && viceSeasonNumber(video) === media.season.number,
    ) ?? null;
  const titleTarget =
    targetVideos.find((video) => viceTitleMatches(video, episodeTitle)) ??
    targetVideos.find(
      (video) => viceEpisodeNumber(video) === media.episode.number && viceTitleMatches(video, episodeTitle),
    ) ??
    null;
  // Season 0 holds specials, and its episode numbers are not always the
  // special's number (VICE files some web episodes in its own season), so the
  // title decides first there.
  let chosen: ViceVideo | null =
    media.season.number === 0 ? (titleTarget ?? exactTarget) : (exactTarget ?? titleTarget);

  if (!chosen) {
    // Specials and web episodes live outside the numbered season (for example
    // an episode the network lists in a "web" season), so look for a title
    // match across the other seasons before giving up.
    const pendingSeasons = seasons.filter((season) => season.id && season.id !== targetSeason?.id);
    for (const season of pendingSeasons) {
      if (!season.id) continue;
      let videos: ViceVideo[] = [];
      try {
        videos = await loadViceSeasonVideos(ctx, show.id as string, season.id);
      } catch {
        continue;
      }
      chosen = videos.find((video) => viceTitleMatches(video, episodeTitle)) ?? null;
      if (chosen) break;
      if (!episodeTitle) {
        const seasonVideos = videos.filter((video) => viceEpisodeNumber(video) === media.episode.number);
        if (seasonVideos.length === 1) {
          chosen = seasonVideos[0];
          break;
        }
      }
    }
  }
  if (!chosen || typeof chosen.id !== "string" || !chosen.id) throw new NotFoundError("Episode not found");

  ctx.progress(80);
  const playlist = `${viceTvEdgeOrigin}/v1/transcoder/manifests/video/${encodeURIComponent(chosen.id)}.m3u8`;
  const stream = makeStreamFromUrl(playlist, {
    referer: `${viceTvOrigin}/`,
    origin: viceTvOrigin,
    typeHint: "hls",
    language: "english",
  }) as Stream & { audioLanguage?: string };
  stream.audioLanguage = "en";
  ctx.progress(100);
  return { embeds: [], stream: [stream] };
}

// ---------------------------------------------------------------------------
// Dailymotion: public search and player metadata APIs, English uploads only.
// ---------------------------------------------------------------------------

const dailymotionApiOrigin = "https://api.dailymotion.com";
const dailymotionPlayerOrigin = "https://www.dailymotion.com";

type DailymotionVideo = { id?: string; title?: string; duration?: number; description?: string };
type DailymotionMetadata = {
  language?: string;
  detected_language?: string;
  qualities?: { auto?: Array<{ type?: string; url?: string }> };
};

async function searchDailymotion(ctx: ScrapeContext, query: string): Promise<DailymotionVideo[]> {
  const url = `${dailymotionApiOrigin}/videos?search=${encodeURIComponent(query)}&fields=id,title,duration&limit=50`;
  const response = await ctx.proxiedFetcher<{ list?: DailymotionVideo[] } | string>(url);
  const parsed = parseJson<{ list?: DailymotionVideo[] }>(response);
  return Array.isArray(parsed?.list) ? parsed.list : [];
}

function isEnglishDailymotionMetadata(metadata: DailymotionMetadata): boolean {
  const language = (metadata.language || metadata.detected_language || "").trim().toLowerCase();
  if (!language) return true;
  return language === "en" || language.startsWith("en-") || language === "eng";
}

async function scrapeDailymotion(ctx: ScrapeContext): Promise<SourcererOutput> {
  const media = ctx.media;
  const info = mediaMatchInfo(media);
  const queries: string[] = [];
  if (media.type === "show") {
    const { number: season } = media.season;
    const { number: episode } = media.episode;
    const pad = (value: number) => String(value).padStart(2, "0");
    queries.push(
      `${media.title} S${season}E${episode}`,
      `${media.title} S${pad(season)} E${pad(episode)}`,
      `${media.title} S${pad(season)}E${pad(episode)}`,
      `${media.title} ${scrapeEpisodeTitle(media) ?? ""}`,
    );
  } else {
    queries.push(`${media.title} ${media.releaseYear} full movie`, `${media.title} full movie`);
  }
  const uniqueQueries = [...new Set(queries.filter((query) => query.trim().length > 0))];

  ctx.progress(15);
  const results = await Promise.all(
    uniqueQueries.map((query) =>
      searchDailymotion(ctx, query).catch(() => [] as DailymotionVideo[]),
    ),
  );
  const candidates = new Map<string, { video: DailymotionVideo; score: number }>();
  for (const list of results) {
    for (const video of list) {
      if (!video || typeof video.id !== "string" || !video.title) continue;
      const score = scoreVideoMatch({ title: video.title, duration: video.duration }, info);
      if (score < 0) continue;
      const existing = candidates.get(video.id);
      if (!existing || score > existing.score) candidates.set(video.id, { video, score });
    }
  }
  const ranked = [...candidates.values()].sort((a, b) => b.score - a.score).slice(0, 4);
  if (ranked.length === 0) throw new NotFoundError("No streams found");

  ctx.progress(55);
  const streams: Stream[] = [];
  for (const { video } of ranked) {
    try {
      const metadataResponse = await ctx.proxiedFetcher<DailymotionMetadata | string>(
        `${dailymotionPlayerOrigin}/player/metadata/video/${encodeURIComponent(video.id as string)}`,
      );
      const metadata = parseJson<DailymotionMetadata>(metadataResponse);
      if (!isEnglishDailymotionMetadata(metadata)) continue;
      const qualities = Array.isArray(metadata?.qualities?.auto) ? metadata.qualities!.auto! : [];
      const playable = qualities.find((entry) => entry?.url && /mpegurl|m3u8/i.test(`${entry.type ?? ""} ${entry.url}`));
      if (!playable?.url) continue;
      const stream = makeStreamFromUrl(playable.url, {
        referer: `${dailymotionPlayerOrigin}/`,
        origin: dailymotionPlayerOrigin,
        typeHint: "hls",
        language: "english",
      }) as Stream & { audioLanguage?: string };
      stream.audioLanguage = "en";
      streams.push(stream);
      if (streams.length >= 2) break;
    } catch {
      // Try the next candidate.
    }
  }
  if (streams.length === 0) throw new NotFoundError("No streams found");
  ctx.progress(100);
  return { embeds: [], stream: streams };
}

// ---------------------------------------------------------------------------
// Invidious (YouTube): direct browser API calls because the hosted proxy is
// blocked; the returned HLS manifest and segments are fetched straight from
// the Invidious instance and use its English audio rendition.
// ---------------------------------------------------------------------------

const invidiousBase = "https://yt.chocolatemoo53.com";

type InvidiousSearchVideo = {
  videoId?: string;
  title?: string;
  author?: string;
  lengthSeconds?: number;
  description?: string;
};
type InvidiousPlaylist = { playlistId?: string; title?: string; videoCount?: number };
type InvidiousPlaylistInfo = {
  title?: string;
  videos?: Array<{ videoId?: string; title?: string; author?: string; lengthSeconds?: number }>;
};
type InvidiousVideo = { title?: string; author?: string; lengthSeconds?: number; hlsUrl?: string; error?: string };

async function fetchInvidious<T>(ctx: ScrapeContext, path: string): Promise<T | null> {
  try {
    const response = await ctx.fetcher<T | string>(`${invidiousBase}${path}`);
    return parseJson<T>(response);
  } catch {
    return null;
  }
}

async function scrapeInvidious(ctx: ScrapeContext): Promise<SourcererOutput> {
  const media = ctx.media;
  const info = mediaMatchInfo(media);
  const queries: string[] = [];
  if (media.type === "show") {
    const { number: season } = media.season;
    const { number: episode } = media.episode;
    const pad = (value: number) => String(value).padStart(2, "0");
    queries.push(
      `${media.title} S${season} Ep.${episode}`,
      `${media.title} S${pad(season)}E${pad(episode)}`,
      `${media.title} Season ${season} Episode ${episode}`,
      `${media.title} ${scrapeEpisodeTitle(media) ?? ""}`,
    );
  } else {
    queries.push(`${media.title} ${media.releaseYear} full movie`, `${media.title} full movie`);
  }
  const uniqueQueries = [...new Set(queries.filter((query) => query.trim().length > 6))];

  ctx.progress(15);
  const candidates = new Map<
    string,
    { id: string; title: string; duration?: number; score: number; fromPlaylist?: boolean }
  >();
  const addCandidate = (id: string | undefined, title: string | undefined, duration?: number, fromPlaylist?: boolean) => {
    if (!id || !title) return;
    const score = scoreVideoMatch({ title, duration, fromPlaylist }, info);
    if (score < 0) return;
    const existing = candidates.get(id);
    if (!existing || score > existing.score) candidates.set(id, { id, title, duration, score, fromPlaylist });
  };

  const searchResults = await Promise.all(
    uniqueQueries.map((query) =>
      fetchInvidious<InvidiousSearchVideo[]>(ctx, `/api/v1/search?q=${encodeURIComponent(query)}&type=video`),
    ),
  );
  for (const results of searchResults) {
    if (!Array.isArray(results)) continue;
    for (const video of results) addCandidate(video.videoId, video.title, video.lengthSeconds);
  }

  // Full-episode playlists catch uploads whose titles do not carry a season or
  // episode label; the title match (or exact code in the playlist) still filters.
  if (media.type === "show") {
    const playlists = await fetchInvidious<InvidiousPlaylist[]>(
      ctx,
      `/api/v1/search?q=${encodeURIComponent(`${media.title} full episodes`)}&type=playlist`,
    );
    const relevant = (Array.isArray(playlists) ? playlists : [])
      .filter((playlist) => {
        const name = normalizeWords(playlist.title ?? "");
        const show = normalizeWords(media.title);
        return !!playlist.playlistId && !!name && (name.includes(show) || /full episode/i.test(playlist.title ?? ""));
      })
      .sort((a, b) => (b.videoCount ?? 0) - (a.videoCount ?? 0))
      .slice(0, 2);
    for (const playlist of relevant) {
      const details = await fetchInvidious<InvidiousPlaylistInfo>(
        ctx,
        `/api/v1/playlists/${encodeURIComponent(playlist.playlistId as string)}`,
      );
      for (const video of details?.videos ?? []) {
        addCandidate(video.videoId, video.title, video.lengthSeconds, true);
      }
    }
  }

  const ranked = [...candidates.values()].sort((a, b) => b.score - a.score).slice(0, 5);
  if (ranked.length === 0) throw new NotFoundError("No streams found");

  ctx.progress(55);
  for (const candidate of ranked) {
    const details = await fetchInvidious<InvidiousVideo>(
      ctx,
      `/api/v1/videos/${encodeURIComponent(candidate.id)}?local=true`,
    );
    if (!details || details.error || typeof details.hlsUrl !== "string" || !details.hlsUrl) continue;
    let playlistUrl: URL;
    try {
      playlistUrl = new URL(details.hlsUrl);
    } catch {
      continue;
    }
    if (!playlistUrl.searchParams.has("local")) playlistUrl.searchParams.set("local", "true");
    ctx.progress(100);
    return {
      embeds: [],
      stream: [
        {
          id: "primary",
          type: "hls",
          playlist: playlistUrl.toString(),
          flags: [flags.CORS_ALLOWED],
          captions: [],
        } as Stream,
      ],
    };
  }
  throw new NotFoundError("No streams found");
}

export function makeExtraSources(): BuiltinSource[] {
  return [
    ...makeVidnestSources(),
    ...makeVidprimeSources(),
    ...makeKurageSources(),
    ...makeFmhySources(),
    makeSource("vice-tv", "VICE TV", ["show"], scrapeViceTv),
    makeSource("dailymotion", "Dailymotion", ["movie", "show"], scrapeDailymotion),
    makeSource("invidious", "YouTube · Invidious", ["movie", "show"], scrapeInvidious),
    ...makeCommunitySources(),
    // VidRock's encodes are commonly Hindi even when labelled English, so it
    // is kept only as a last resort after the reliable sources.
    ...makeVidrockSources(),
  ] as unknown as BuiltinSource[];
}

export const extraSourceInternals = {
  decryptVidrockUrl: async (url: string) =>
    (await decryptAesGcm(base64UrlToBytes(url), hexToBytes(vidrockAesKey))).replace(/\0+$/, ""),
  decryptVidnest,
  vidrockProviders,
  invidiousBase,
  viceTvOrigin,
  resetCaches: () => {
    vidrockPayloadCache.clear();
    aniListMatchCache.clear();
  },
};
