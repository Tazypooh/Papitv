import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { loadTitleMatch } from "@/backend/recommendation/feed";
import { Icon, Icons } from "@/components/Icon";
import { Modal, ModalCard, useModal } from "@/components/overlays/Modal";
import { usePlayerStore } from "@/stores/player/store";
import { tasteKeyFor, useTasteStore } from "@/stores/taste";

const MODAL_ID = "rate-title";

export function RateControl() {
  const { t } = useTranslation();
  const modal = useModal(MODAL_ID);
  const meta = usePlayerStore((s) => s.meta);
  const ratings = useTasteStore((s) => s.ratings);
  const setRating = useTasteStore((s) => s.setRating);
  const removeRating = useTasteStore((s) => s.removeRating);
  const [matchPct, setMatchPct] = useState<number | null>(null);
  const [matchLoading, setMatchLoading] = useState(false);
  const [saved, setSaved] = useState(false);

  const key = meta?.tmdbId ? tasteKeyFor(meta.type, meta.tmdbId) : "";
  const stars = (key && ratings[key]?.stars) || 0;

  useEffect(() => {
    setSaved(false);
    setMatchPct(null);
  }, [key]);

  useEffect(() => {
    if (!modal.isShown || !meta?.tmdbId) return;
    let cancelled = false;
    setMatchLoading(true);
    loadTitleMatch(
      {
        tmdbId: meta.tmdbId,
        type: meta.type,
        title: meta.title,
        year: meta.releaseYear,
        poster: meta.poster,
      },
      ratings,
    )
      .then((pct) => {
        if (!cancelled) setMatchPct(pct);
      })
      .catch(() => {
        if (!cancelled) setMatchPct(null);
      })
      .finally(() => {
        if (!cancelled) setMatchLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [modal.isShown, meta, ratings]);

  const rate = useCallback(
    (value: number) => {
      if (!meta?.tmdbId) return;
      const ratingKey = tasteKeyFor(meta.type, meta.tmdbId);
      if (value === 0) {
        removeRating(ratingKey);
      } else {
        setRating(ratingKey, value, {
          title: meta.title,
          year: meta.releaseYear,
          poster: meta.poster,
          type: meta.type,
        });
      }
      setSaved(true);
    },
    [meta, removeRating, setRating],
  );

  if (!meta?.tmdbId) return null;

  return (
    <>
      <button
        type="button"
        aria-label={t("player.rate.button")}
        title={t("player.rate.button")}
        onClick={modal.show}
        className="tabbable flex items-center gap-2 rounded-full p-2 text-white transition-colors hover:bg-video-buttonBackground hover:bg-opacity-50">
        <Icon className={`text-xl ${stars > 0 ? "text-buttons-purple" : ""}`} icon={stars > 0 ? Icons.STAR : Icons.STAR_OUTLINE} />
        <span className="hidden text-xs font-semibold sm:inline">{stars > 0 ? t("player.rate.score", { count: stars }) : t("player.rate.button")}</span>
      </button>

      <Modal id={MODAL_ID}>
        <ModalCard>
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-type-emphasis">{t("player.rate.title")}</h2>
              <p className="mt-1 text-sm text-type-secondary">{meta.title}</p>
            </div>
            <button type="button" aria-label={t("overlays.close")} className="rounded p-2 text-white hover:bg-white/10" onClick={modal.hide}>
              <Icon icon={Icons.X} />
            </button>
          </div>

          <div className="mt-5 rounded-lg bg-background-secondary px-4 py-3 text-sm text-type-secondary" role="status">
            {matchLoading
              ? t("player.rate.matchLoading")
              : matchPct !== null
                ? t("player.rate.match", { percent: matchPct })
                : t("player.rate.hint")}
          </div>

          <div className="mx-auto mt-6 w-full max-w-[300px]">
            <div className="flex items-center justify-center gap-2">
              {[1, 2, 3, 4, 5].map((value) => (
                <button
                  key={value}
                  type="button"
                  title={t(`player.rate.meanings.${value}`)}
                  aria-label={`${t("player.rate.star", { count: value })} — ${t(`player.rate.meanings.${value}`)}`}
                  aria-pressed={stars === value}
                  onClick={() => rate(value)}
                  className="tabbable rounded-full p-2 transition-transform duration-100 hover:scale-110 active:scale-95">
                  <Icon
                    className={`text-4xl ${value <= stars ? "text-buttons-purple" : "text-type-secondary"}`}
                    icon={value <= stars ? Icons.STAR : Icons.STAR_OUTLINE}
                  />
                </button>
              ))}
            </div>
            <div className="mt-1 grid grid-cols-[repeat(5,minmax(0,1fr))] gap-0.5 text-center">
              {[1, 2, 3, 4, 5].map((value) => (
                <span
                  key={value}
                  className={`min-w-0 break-words px-0.5 text-[10px] leading-tight ${
                    value === stars ? "font-semibold text-white" : value < stars ? "text-buttons-purple" : "text-type-secondary"
                  }`}>
                  {t(`player.rate.meanings.${value}`)}
                </span>
              ))}
            </div>
          </div>

          <p className="mt-4 text-center text-sm text-type-secondary">
            {saved
              ? t("player.rate.saved")
              : stars > 0
                ? `${t("player.rate.score", { count: stars })} — ${t(`player.rate.meanings.${stars}`)}`
                : t("player.rate.hint")}
          </p>

          {stars > 0 ? (
            <div className="mt-5 flex justify-center">
              <button
                type="button"
                className="rounded-lg bg-buttons-cancel px-4 py-2 text-sm font-medium text-white"
                onClick={() => rate(0)}>
                {t("player.rate.remove")}
              </button>
            </div>
          ) : null}
        </ModalCard>
      </Modal>
    </>
  );
}
