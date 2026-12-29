import { useCallback, useEffect, useMemo, useState } from "react";
import subsrt from "subsrt-ts";

import { downloadCaption, downloadWebVTT } from "@/backend/helpers/subs";
import { Caption, CaptionListItem } from "@/stores/player/slices/source";
import { usePlayerStore } from "@/stores/player/store";
import { useSubtitleStore } from "@/stores/subtitles";
import { isEnglishLanguage, pickEnglishLanguageMatch } from "@/utils/language";

import { filterDuplicateCaptionCues, parseVttSubtitles } from "../utils/captions";

export function useCaptions() {
  const setLanguage = useSubtitleStore((s) => s.setLanguage);
  const enabled = useSubtitleStore((s) => s.enabled);
  const resetSubtitleSpecificSettings = useSubtitleStore((s) => s.resetSubtitleSpecificSettings);
  const setCaption = usePlayerStore((s) => s.setCaption);
  const lastSelectedLanguage = useSubtitleStore((s) => s.lastSelectedLanguage);

  const captionList = usePlayerStore((s) => s.captionList);
  const display = usePlayerStore((s) => s.display);
  const source = usePlayerStore((s) => s.source);
  const getSubtitleTracks = usePlayerStore((s) => s.display?.getSubtitleTracks);
  const setSubtitlePreference = usePlayerStore((s) => s.display?.setSubtitlePreference);

  // HLS subtitle tracks only exist once the manifest (or a level switch) has
  // parsed them, which is well after the source was set. Keep a reactive copy
  // so the caption menu and the automatic English selection see them the
  // moment they show up.
  const [hlsCaptionList, setHlsCaptionList] = useState<CaptionListItem[]>([]);
  useEffect(() => {
    if (!display) {
      setHlsCaptionList([]);
      return;
    }
    const update = () => setHlsCaptionList(display.getCaptionList());
    update();
    display.on("captions", update);
    return () => display.off("captions", update);
  }, [display]);

  useEffect(() => {
    setHlsCaptionList(display ? display.getCaptionList() : []);
    // The display carries the freshly created hls instance; only source changes matter here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const captions = useMemo(() => (captionList.length !== 0 ? captionList : hlsCaptionList), [captionList, hlsCaptionList]);

  const selectCaptionById = useCallback(
    async (captionId: string): Promise<boolean> => {
      const caption = captions.find((v) => v.id === captionId && isEnglishLanguage(v.language));
      if (!caption) return false;

      const captionToSet: Caption = {
        id: caption.id,
        language: caption.language,
        url: caption.url,
        srtData: "",
      };

      if (!caption.hls) {
        captionToSet.srtData = await downloadCaption(caption);
      } else {
        // request a language change to hls, so it can load the subtitles
        await setSubtitlePreference?.(caption.language);
        const track = getSubtitleTracks?.().find((t) => t.id.toString() === caption.id && t.details !== undefined);
        if (!track) throw new Error("Subtitle track is not ready");

        const fragments = track.details?.fragments?.filter((frag) => frag !== null && frag.url !== null) ?? [];
        const vttCaptions = (
          await Promise.all(
            fragments.map(async (frag) => {
              const vtt = await downloadWebVTT(frag.url);
              return parseVttSubtitles(vtt);
            }),
          )
        ).flat();

        const filtered = filterDuplicateCaptionCues(vttCaptions);
        captionToSet.srtData = subsrt.build(filtered, { format: "srt" });
      }

      if (!captionToSet.srtData) throw new Error("Subtitles are empty");
      setCaption(captionToSet);
      resetSubtitleSpecificSettings();
      setLanguage(caption.language);
      return true;
    },
    [setLanguage, captions, setCaption, resetSubtitleSpecificSettings, getSubtitleTracks, setSubtitlePreference],
  );

  const selectLanguage = useCallback(
    async (language: string): Promise<boolean> => {
      const match = pickEnglishLanguageMatch(captions, language);
      if (!match) return false;
      // Highest rated English subtitle first; if it fails to load, try the next one.
      const ordered = [match, ...captions.filter((caption) => isEnglishLanguage(caption.language) && caption !== match)];
      for (const caption of ordered) {
        try {
          if (await selectCaptionById(caption.id)) return true;
        } catch {
          // Try the next candidate.
        }
      }
      return false;
    },
    [captions, selectCaptionById],
  );

  const disable = useCallback(async () => {
    setCaption(null);
    setLanguage(null);
  }, [setCaption, setLanguage]);

  const selectLastUsedLanguage = useCallback(async () => {
    const language = lastSelectedLanguage ?? "en";
    return selectLanguage(language);
  }, [lastSelectedLanguage, selectLanguage]);

  const toggleLastUsed = useCallback(async () => {
    if (enabled) disable();
    else await selectLastUsedLanguage();
  }, [selectLastUsedLanguage, disable, enabled]);

  /** Always turn English subtitles on when available, even if they were turned off before. */
  const selectEnglishIfAvailable = useCallback(async () => selectLanguage("en"), [selectLanguage]);

  return {
    captions,
    selectLanguage,
    disable,
    selectLastUsedLanguage,
    toggleLastUsed,
    selectEnglishIfAvailable,
    selectCaptionById,
  };
}
