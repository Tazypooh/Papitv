import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, Icons } from "@/components/Icon";
import { useChromecastAvailable } from "@/hooks/useChromecastAvailable";
import { usePlayerStore } from "@/stores/player/store";

export function ConnectToTV() {
  const { t } = useTranslation();
  const canAirplay = usePlayerStore((state) => state.interface.canAirplay);
  const display = usePlayerStore((state) => state.display);
  const castInstance = usePlayerStore((state) => state.casting.instance);
  const isCasting = usePlayerStore((state) => state.interface.isCasting);
  const castAvailable = useChromecastAvailable();
  const canChromecast = castAvailable === true && castInstance !== null;
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  useEffect(() => {
    if (!open) return;

    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  const connectAirplay = () => {
    setOpen(false);
    display?.startAirplay();
  };

  const connectChromecast = () => {
    setOpen(false);
    void castInstance?.requestSession().catch(() => {});
  };

  const openOptions = () => {
    if (isAppleMobile) {
      setOpen((value) => !value);
      return;
    }
    if (canAirplay && canChromecast) {
      setOpen((value) => !value);
      return;
    }
    if (canAirplay) {
      connectAirplay();
      return;
    }
    if (canChromecast) {
      connectChromecast();
      return;
    }
    setOpen((value) => !value);
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-label={isCasting ? t("player.connectToTv.connected") : t("player.connectToTv.button")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="connect-to-tv-options"
        title={isCasting ? t("player.connectToTv.connected") : t("player.connectToTv.button")}
        onClick={openOptions}
        className="tabbable flex items-center gap-2 rounded-full p-2 text-type-link transition-colors hover:bg-video-buttonBackground hover:bg-opacity-50">
        <Icon className="text-2xl" icon={Icons.AIRPLAY} />
        <span className="sr-only">{t("player.connectToTv.button")}</span>
      </button>

      {open ? (
        <div
          id="connect-to-tv-options"
          role="dialog"
          aria-label={t("player.connectToTv.button")}
          className="absolute right-0 top-full z-50 mt-2 min-w-56 rounded-xl border border-utils-divider bg-modal-background p-3 shadow-xl">
          {canAirplay || canChromecast ? (
            <div className="space-y-1">
              {canAirplay ? (
                <button
                  type="button"
                  onClick={connectAirplay}
                  className="w-full rounded-lg px-3 py-2 text-left text-white transition-colors hover:bg-background-secondaryHover">
                  {t("player.connectToTv.airplay")}
                </button>
              ) : null}
              {canChromecast ? (
                <button
                  type="button"
                  onClick={connectChromecast}
                  className="w-full rounded-lg px-3 py-2 text-left text-white transition-colors hover:bg-background-secondaryHover">
                  {t("player.connectToTv.chromecast")}
                </button>
              ) : null}
            </div>
          ) : (
            <p role="status" className="max-w-64 p-2 text-sm text-type-secondary">
              {castAvailable === null && !canAirplay ? t("player.connectToTv.checking") : t("player.connectToTv.unavailable")}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
