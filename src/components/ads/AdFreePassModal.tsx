import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, Icons } from "@/components/Icon";
import { adsConfig } from "@/setup/ads";
import { formatRemaining, hasAdFreePass, useAdPassStore } from "@/stores/adPass";

import { AdFrame } from "./AdSlot";

const REWARD_FRAME_HEIGHT = 230;

export function AdFreePassModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const pass = adsConfig().pass;
  const expiresAt = useAdPassStore((s) => s.expiresAt);
  const views = useAdPassStore((s) => s.views);
  const completeView = useAdPassStore((s) => s.completeView);

  const [watching, setWatching] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [claimed, setClaimed] = useState(false);
  const timerRef = useRef<number | null>(null);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Reset the flow when the sheet closes, and stop the countdown on unmount.
  useEffect(() => {
    if (open) return undefined;
    stopTimer();
    setWatching(false);
    setSecondsLeft(0);
    setClaimed(false);
    return undefined;
  }, [open, stopTimer]);

  useEffect(() => () => stopTimer(), [stopTimer]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const active = hasAdFreePass(expiresAt);
  const done = views;

  const startAd = () => {
    if (watching) return;
    setClaimed(false);
    setWatching(true);
    setSecondsLeft(pass.seconds);
    stopTimer();
    timerRef.current = window.setInterval(() => {
      setSecondsLeft((current) => {
        if (current <= 1) {
          stopTimer();
          return 0;
        }
        return current - 1;
      });
    }, 1000);
  };

  const claim = () => {
    stopTimer();
    completeView();
    setWatching(false);
    setSecondsLeft(0);
    setClaimed(true);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("ads.pass.title", { hours: pass.hours })}
      className="fixed inset-0 z-[110] flex items-end justify-center bg-black/70 p-4 backdrop-blur-sm sm:items-center"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}>
      <div className="w-full max-w-md rounded-2xl border border-utils-divider bg-modal-background p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-white">
              {active ? t("ads.pass.active", { time: formatRemaining(expiresAt - Date.now()) }) : t("ads.pass.title", { hours: pass.hours })}
            </h2>
            <p className="mt-1 text-sm text-type-secondary">
              {active ? t("ads.pass.activeHint") : t("ads.pass.subtitle", { views: pass.views, hours: pass.hours })}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("ads.pass.close")}
            className="tabbable flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-utils-divider text-type-secondary transition-colors hover:border-type-secondary hover:text-white">
            <Icon icon={Icons.X} />
          </button>
        </div>

        {watching ? (
          <div className="mt-4">
            <div className="overflow-hidden rounded-xl border border-utils-divider bg-black">
              {pass.html ? (
                <AdFrame html={pass.html} height={REWARD_FRAME_HEIGHT} />
              ) : (
                <div className="flex items-center justify-center px-4 text-center text-sm text-type-secondary" style={{ height: REWARD_FRAME_HEIGHT }}>
                  {t("ads.pass.adFallback")}
                </div>
              )}
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="text-sm text-type-secondary">
                {secondsLeft > 0 ? t("ads.pass.watching", { seconds: secondsLeft }) : t("ads.pass.watched")}
              </p>
              <button
                type="button"
                disabled={secondsLeft > 0}
                onClick={claim}
                className="tabbable rounded-lg bg-buttons-purple px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-buttons-purpleHover disabled:opacity-50">
                {t("ads.pass.claim")}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-buttons-purple transition-all"
                style={{ width: `${Math.min(100, Math.round((done / pass.views) * 100))}%` }}
              />
            </div>
            <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-type-secondary">
              {t("ads.pass.progress", { done, views: pass.views })}
            </p>
            {claimed && active ? (
              <p className="mt-3 rounded-lg bg-buttons-purple/15 px-3 py-2 text-sm font-semibold text-white">
                {t("ads.pass.success", { hours: pass.hours })}
              </p>
            ) : null}
            <button
              type="button"
              onClick={startAd}
              className="tabbable mt-4 w-full rounded-lg bg-buttons-purple px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-buttons-purpleHover">
              {active ? t("ads.pass.extend") : t("ads.pass.watch")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
