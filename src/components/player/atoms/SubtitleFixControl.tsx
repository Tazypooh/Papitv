import { useSyncExternalStore } from "react";

import {
  isWatchPartyRemoteSubtitlesControlled,
  subscribeWatchPartyRemoteSubtitles,
} from "@/backend/watchParty";
import { Icon, Icons } from "@/components/Icon";
import { usePlayerStore } from "@/stores/player/store";
import { useSubtitleStore } from "@/stores/subtitles";

const STEP_SECONDS = 0.5;

/**
 * Obvious one-tap fix for subtitle timing. "Ahead" means the caption appears
 * before the dialogue, so it shifts later; "behind" shifts it earlier.
 */
export function SubtitleFixControl() {
  const caption = usePlayerStore((s) => s.caption.selected);
  const captionAsTrack = usePlayerStore((s) => s.caption.asTrack);
  const delay = useSubtitleStore((s) => s.delay);
  const setDelay = useSubtitleStore((s) => s.setDelay);
  const remoteControlled = useSyncExternalStore(
    subscribeWatchPartyRemoteSubtitles,
    isWatchPartyRemoteSubtitlesControlled,
  );

  if (!caption || captionAsTrack || remoteControlled) return null;

  const nudge = (amount: number) => {
    const next = Math.round((delay + amount) * 10) / 10;
    if (next === delay) return;
    setDelay(next);
  };

  return (
    <div className="pointer-events-auto mt-2 flex justify-center">
      <div className="flex max-w-full flex-wrap items-center justify-center gap-1 rounded-full border border-white/25 bg-black/75 p-1 text-[11px] font-semibold text-white shadow-lg">
        <Icon icon={Icons.CAPTIONS} className="ml-1.5 text-base text-white/80" />
        <button
          type="button"
          title="Subtitles are ahead — shift them later by 0.5s"
          aria-label="Subtitles are ahead — shift them later by half a second"
          onClick={() => nudge(STEP_SECONDS)}
          className="tabbable whitespace-nowrap rounded-full bg-white/15 px-2 py-1 transition-[background-color,transform] duration-100 hover:bg-white/25 active:scale-95">
          Subtitles ahead
        </button>
        <button
          type="button"
          title="Subtitles are behind — shift them earlier by 0.5s"
          aria-label="Subtitles are behind — shift them earlier by half a second"
          onClick={() => nudge(-STEP_SECONDS)}
          className="tabbable whitespace-nowrap rounded-full bg-white/15 px-2 py-1 transition-[background-color,transform] duration-100 hover:bg-white/25 active:scale-95">
          Subtitles behind
        </button>
      </div>
    </div>
  );
}
