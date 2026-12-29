import { useCallback, useEffect, useMemo, useRef } from "react";

import { usePlayerStore } from "@/stores/player/store";
import { useVolumeStore } from "@/stores/volume";

import { useCaptions } from "./useCaptions";

export function useInitializePlayer() {
  const display = usePlayerStore((s) => s.display);
  const volume = useVolumeStore((s) => s.volume);

  const init = useCallback(() => {
    // A stored 0 (from an old mute) left every source silent; always start audible.
    display?.setVolume(volume > 0 ? volume : 1);
  }, [display, volume]);

  return {
    init,
  };
}

export function useInitializeSource() {
  const source = usePlayerStore((s) => s.source);
  const sourceIdentifier = useMemo(() => (source ? JSON.stringify(source) : null), [source]);
  const { captions, selectEnglishIfAvailable } = useCaptions();
  const attemptedFor = useRef<string | null>(null);

  // English subtitles switch on by themselves for every new source. Captions
  // can arrive after the source does (HLS subtitle tracks load with the
  // manifest), so keep trying until they show up.
  useEffect(() => {
    if (!sourceIdentifier) {
      attemptedFor.current = null;
      return;
    }
    if (attemptedFor.current === sourceIdentifier) return;
    if (captions.length === 0) return;

    attemptedFor.current = sourceIdentifier;
    void selectEnglishIfAvailable()
      .then((selected) => {
        if (!selected && attemptedFor.current === sourceIdentifier) attemptedFor.current = null;
      })
      .catch(() => {
        if (attemptedFor.current === sourceIdentifier) attemptedFor.current = null;
      });
  }, [sourceIdentifier, captions, selectEnglishIfAvailable]);
}
