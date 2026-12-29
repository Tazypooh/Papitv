import { AudioTrack } from "@/stores/player/slices/source";
import { SourceSliceSource } from "@/stores/player/utils/qualities";
import { isEnglishAudioTrack, normalizeLanguageCode } from "@/utils/language";

export type AudioMode = "sub" | "dub";

const UNKNOWN_LANGUAGE_VALUES = new Set(["", "und", "unknown", "undefined", "unk", "mul", "zxx", "n/a", "na"]);

export function isKnownLanguage(language?: string | null): boolean {
  const normalized = language?.trim().toLowerCase().replace(/_/g, "-");
  return !!normalized && !UNKNOWN_LANGUAGE_VALUES.has(normalized);
}

/** The audio language a track actually carries, or null when it is unlabelled. */
export function audioTrackMode(track: AudioTrack): AudioMode | null {
  if (isEnglishAudioTrack(track.language, track.label)) return "dub";
  if (isKnownLanguage(track.language) || isKnownLanguage(track.label)) return "sub";
  return null;
}

export type AudioState = {
  sourceId: string | null;
  source: SourceSliceSource | null;
  audioTracks: AudioTrack[];
  currentAudioTrack: AudioTrack | null;
};

/** Reads the mode from the audio being played, not from the source's name. */
export function isDubAudio(state: AudioState): boolean {
  const currentMode = state.currentAudioTrack ? audioTrackMode(state.currentAudioTrack) : null;
  if (currentMode) return currentMode === "dub";
  const knownModes = state.audioTracks.map(audioTrackMode).filter((mode): mode is AudioMode => mode !== null);
  if (knownModes.length > 0) return knownModes.includes("dub");
  const proof = state.source?.audioProof;
  if (proof?.primaryLanguage) return normalizeLanguageCode(proof.primaryLanguage) === "en";
  if (proof) return proof.tracks.length > 0 || proof.language === "en";
  return state.sourceId === "zendub";
}
