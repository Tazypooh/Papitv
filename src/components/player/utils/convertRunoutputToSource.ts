import { Stream } from "@movie-web/providers";

import { AudioLanguageProof, SourceFileStream, SourceQuality, SourceSliceSource } from "@/stores/player/utils/qualities";

const allowedQualitiesMap: Record<SourceQuality, SourceQuality> = {
  "4k": "4k",
  "1080": "1080",
  "480": "480",
  "360": "360",
  "720": "720",
  unknown: "unknown",
};
const allowedQualities = Object.keys(allowedQualitiesMap);
const allowedFileTypes = ["mp4"];

function isAllowedQuality(inp: string): inp is SourceQuality {
  return allowedQualities.includes(inp);
}

/** Scrapers label the same quality in different ways ("1080p", "HD", "auto"...). */
function qualityKeyToQuality(key: string): SourceQuality | null {
  const trimmed = key.trim().toLowerCase();
  if (isAllowedQuality(trimmed)) return trimmed;
  const cleaned = trimmed.replace(/[\s_-]+/g, "").replace(/p$/, "");
  if (cleaned === "2160" || cleaned === "uhd") return "4k";
  if (cleaned === "1080" || cleaned === "fhd" || cleaned === "fullhd") return "1080";
  if (cleaned === "720" || cleaned === "hd") return "720";
  if (cleaned === "480" || cleaned === "sd") return "480";
  if (cleaned === "360" || cleaned === "low") return "360";
  if (cleaned === "auto" || cleaned === "normal" || cleaned === "default") return "unknown";
  return null;
}

export function convertRunoutputToSource(out: { stream: Stream }, audioProof: AudioLanguageProof): SourceSliceSource {
  if (!audioProof) throw new Error("Audio language information is missing");

  if (out.stream.type === "hls") {
    return {
      type: "hls",
      url: out.stream.playlist,
      audioProof,
      headers: out.stream.headers,
      preferredHeaders: out.stream.preferredHeaders,
    };
  }
  if (out.stream.type === "file") {
    const qualities: Partial<Record<SourceQuality, SourceFileStream>> = {};
    Object.entries(out.stream.qualities).forEach((entry) => {
      const quality = qualityKeyToQuality(entry[0]);
      if (!quality) {
        console.warn(`unrecognized quality: ${entry[0]}`);
        return;
      }
      if (!allowedFileTypes.includes(entry[1].type)) {
        console.warn(`unrecognized file type: ${entry[1].type}`);
        return;
      }
      qualities[quality] = {
        type: entry[1].type,
        url: entry[1].url,
        audioProof,
      };
    });
    // A file stream with no usable quality key would make the player throw;
    // keep the first playable file under the generic "unknown" quality.
    if (Object.keys(qualities).length === 0) {
      const first = Object.values(out.stream.qualities).find((quality) => !!quality?.url);
      if (first) qualities.unknown = { type: "mp4", url: first.url, audioProof };
    }
    return {
      type: "file",
      qualities,
      audioProof,
      headers: out.stream.headers,
      preferredHeaders: out.stream.preferredHeaders,
    };
  }
  throw new Error("unrecognized type");
}
