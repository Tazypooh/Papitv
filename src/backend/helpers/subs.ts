import { list } from "subsrt-ts";

import { proxiedFetch } from "@/backend/helpers/fetch";
import { convertSubtitlesToSrt } from "@/components/player/utils/captions";
import { CaptionListItem } from "@/stores/player/slices/source";
import { SimpleCache } from "@/utils/cache";

import { isExtensionActiveCached, sendExtensionRequest } from "../extension/messaging";

export const subtitleTypeList = list().map((type) => `.${type}`);
const downloadCache = new SimpleCache<string, string>();
downloadCache.setCompare((a, b) => a === b);
const expirySeconds = 24 * 60 * 60;

/**
 * OpenSubtitles' legacy download links are gzipped SRT/ASS files. Fetch them as
 * bytes and inflate in the browser before they go through the SRT converter.
 */
async function fetchGzipCaption(url: string): Promise<string> {
  const buffer = await proxiedFetch<ArrayBuffer>(url, { responseType: "arrayBuffer" });
  if (typeof DecompressionStream === "undefined") throw new Error("gzip subtitles are not supported here");
  const body = new Response(buffer).body;
  if (!body) throw new Error("empty caption download");
  const decompressor = new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  const text = await new Response(body.pipeThrough(decompressor)).text();
  if (!text) throw new Error("empty caption download");
  return text;
}

/**
 * Always returns SRT
 */
export async function downloadCaption(caption: CaptionListItem): Promise<string> {
  const cached = downloadCache.get(caption.url);
  if (cached) return cached;

  let data: string | undefined;
  const isGzip = caption.url.toLowerCase().split("?")[0].endsWith(".gz");
  if (caption.needsProxy) {
    if (isExtensionActiveCached()) {
      const extensionResponse = await sendExtensionRequest({
        url: caption.url,
        method: "GET",
      });
      if (!extensionResponse?.success || typeof extensionResponse.response.body !== "string") {
        throw new Error("failed to get caption data from extension");
      }

      data = extensionResponse.response.body;
    } else if (isGzip) {
      data = await fetchGzipCaption(caption.url).catch(() => undefined);
    } else {
      data = await proxiedFetch<string>(caption.url, { responseType: "text" });
    }
  } else {
    data = await fetch(caption.url).then((v) => v.text());
  }
  if (!data) throw new Error("failed to get caption data");

  const output = convertSubtitlesToSrt(data);
  downloadCache.set(caption.url, output, expirySeconds);
  return output;
}

/**
 * Downloads the WebVTT content. No different than a simple
 * get request with a cache.
 */
export async function downloadWebVTT(url: string): Promise<string> {
  const cached = downloadCache.get(url);
  if (cached) return cached;

  const data = await fetch(url).then((v) => v.text());
  return data;
}
