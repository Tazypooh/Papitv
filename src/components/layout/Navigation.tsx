import { useCallback, useEffect, useRef, useState } from "react";
import classNames from "classnames";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { mediaItemToId } from "@/backend/metadata/tmdb";
import { loadRandomTitle } from "@/backend/recommendation/browse";
import { NoUserAvatar, UserAvatar } from "@/components/Avatar";
import { Icon, Icons } from "@/components/Icon";
import { LinksDropdown } from "@/components/LinksDropdown";
import { Lightbar } from "@/components/utils/Lightbar";
import { useAuth } from "@/hooks/auth/useAuth";
import { BlurEllipsis } from "@/pages/layouts/SubPageLayout";
import { useBannerSize } from "@/stores/banner";
import { MediaItem } from "@/utils/mediaTypes";

import { BrandPill } from "./BrandPill";

export interface NavigationProps {
  bg?: boolean;
  noLightbar?: boolean;
  doBackground?: boolean;
}

// Pip positions for each die face (1-6), laid out inside the die body.
const DIE_PIPS: Record<number, Array<[number, number]>> = {
  1: [[12, 12]],
  2: [
    [7.4, 7.4],
    [16.6, 16.6],
  ],
  3: [
    [7.4, 7.4],
    [12, 12],
    [16.6, 16.6],
  ],
  4: [
    [7.4, 7.4],
    [16.6, 7.4],
    [7.4, 16.6],
    [16.6, 16.6],
  ],
  5: [
    [7.4, 7.4],
    [16.6, 7.4],
    [12, 12],
    [7.4, 16.6],
    [16.6, 16.6],
  ],
  6: [
    [8.2, 7.2],
    [15.8, 7.2],
    [8.2, 12],
    [15.8, 12],
    [8.2, 16.8],
    [15.8, 16.8],
  ],
};

/** A tilted white die with pink pips, matching the site's accent colour. */
function DiceIcon(props: { face: number; className?: string }) {
  const pips = DIE_PIPS[props.face] ?? DIE_PIPS[5];
  return (
    <svg viewBox="0 0 24 24" className={props.className} aria-hidden="true">
      <rect x="3.6" y="4.4" width="17" height="17" rx="4.6" transform="rotate(-8 12 12)" fill="currentColor" opacity="0.35" />
      <rect x="3" y="3" width="17" height="17" rx="4.6" transform="rotate(-8 12 12)" fill="#ffffff" />
      <g fill="#ec4899" transform="rotate(-8 12 12)">
        {pips.map(([cx, cy]) => (
          <circle key={`${cx}:${cy}`} cx={cx} cy={cy} r="1.35" />
        ))}
      </g>
    </svg>
  );
}

const ROLL_FLICKER_MS = 85;
const ROLL_MIN_MS = 700;
const ROLL_SETTLE_MS = 240;

export function Navigation(props: NavigationProps) {
  const bannerHeight = useBannerSize();
  const { loggedIn } = useAuth();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [rolling, setRolling] = useState(false);
  const [face, setFace] = useState(5);
  const rollTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (rollTimer.current !== undefined) window.clearInterval(rollTimer.current);
    };
  }, []);

  // The dice button: tumble through random faces while a random movie or show
  // is picked, land on a number, then open it.
  const pickRandom = useCallback(async () => {
    if (rolling) return;
    setRolling(true);
    const flicker = () => setFace(1 + Math.floor(Math.random() * 6));
    flicker();
    rollTimer.current = window.setInterval(flicker, ROLL_FLICKER_MS);
    const startedAt = Date.now();

    let media: MediaItem | null = null;
    try {
      media = await loadRandomTitle();
    } catch {
      media = null;
    }
    const elapsed = Date.now() - startedAt;
    if (elapsed < ROLL_MIN_MS) {
      await new Promise((resolve) => setTimeout(resolve, ROLL_MIN_MS - elapsed));
    }
    if (rollTimer.current !== undefined) {
      window.clearInterval(rollTimer.current);
      rollTimer.current = undefined;
    }
    setFace(1 + Math.floor(Math.random() * 6));
    setRolling(false);
    if (!media) return;
    await new Promise((resolve) => setTimeout(resolve, ROLL_SETTLE_MS));
    navigate(`/title/${encodeURIComponent(mediaItemToId(media))}`);
  }, [navigate, rolling]);

  return (
    <>
      {/* lightbar */}
      {!props.noLightbar ? (
        <div
          className="absolute inset-x-0 top-0 flex h-[88px] items-center justify-center"
          style={{
            top: `${bannerHeight}px`,
          }}>
          <div className="absolute inset-x-0 -mt-[22%] flex items-center sm:mt-0">
            <Lightbar />
          </div>
        </div>
      ) : null}

      {/* backgrounds - these are seperate because of z-index issues */}
      <div
        className="fixed z-[20] pointer-events-none left-0 right-0 top-0 min-h-[150px]"
        style={{
          top: `${bannerHeight}px`,
        }}>
        <div
          className={classNames(
            "fixed left-0 right-0 h-20 flex items-center",
            props.doBackground ? "bg-background-main border-b border-utils-divider border-opacity-50" : null,
          )}>
          {props.doBackground ? (
            <div className="absolute w-full h-full inset-0 overflow-hidden">
              <BlurEllipsis positionClass="absolute" />
            </div>
          ) : null}
          <div className="opacity-0 absolute inset-0 block h-20 pointer-events-auto" />
          <div className={`${props.bg ? "opacity-100" : "opacity-0"} absolute inset-0 block h-24 bg-background-main transition-opacity duration-300`}>
            <div className="absolute -bottom-24 h-24 w-full bg-gradient-to-b from-background-main to-transparent" />
          </div>
        </div>
      </div>

      {/* content */}
      <div
        className="fixed pointer-events-none left-0 right-0 z-[60] top-0 min-h-[150px]"
        style={{
          top: `${bannerHeight}px`,
        }}>
        <div className={classNames("fixed left-0 right-0 flex items-center")}>
          <div className="px-7 py-5 relative z-[60] flex flex-1 items-center justify-between">
            <div className="flex items-center space-x-1.5 ssm:space-x-3 pointer-events-auto">
              <Link className="block tabbable rounded-full text-xs ssm:text-base" to="/">
                <BrandPill clickable hideTextOnMobile />
              </Link>
              <Link
                to="/discover"
                className="tabbable flex items-center gap-1.5 rounded-full bg-pill-background bg-opacity-50 px-3 py-2 text-xs font-bold text-white backdrop-blur-lg transition-[background,transform] duration-100 hover:scale-105 hover:bg-pill-backgroundHover ssm:text-sm">
                <Icon className="text-lg" icon={Icons.FILM} />
                {t("navigation.menu.browse")}
              </Link>
              <button
                type="button"
                onClick={() => void pickRandom()}
                disabled={rolling}
                title={t("navigation.menu.random")}
                aria-label={t("navigation.menu.random")}
                className="group tabbable relative flex h-9 w-9 items-center justify-center rounded-full bg-buttons-purple text-white shadow-[0_4px_14px_rgba(236,72,153,0.35)] ring-1 ring-white/20 transition-transform duration-150 hover:scale-110 active:scale-95 disabled:opacity-70">
                <span
                  aria-hidden="true"
                  className={classNames(
                    "pointer-events-none absolute bottom-[4px] left-1/2 h-[3px] w-[18px] -translate-x-1/2 rounded-full bg-black/45 blur-[1.5px]",
                    rolling ? "dice-shadow-rolling" : "opacity-40",
                  )}
                />
                <span
                  className={classNames(
                    "flex h-6 w-6 items-center justify-center drop-shadow-[0_1px_1px_rgba(0,0,0,0.3)] transition-transform duration-300 group-hover:-rotate-12",
                    rolling ? "dice-rolling" : "",
                  )}>
                  <DiceIcon face={face} className="h-6 w-6" />
                </span>
              </button>
              <Link
                to="/feedback"
                className="tabbable flex items-center gap-1.5 rounded-full bg-pill-background bg-opacity-50 px-3 py-2 text-xs font-bold text-white backdrop-blur-lg transition-[background,transform] duration-100 hover:scale-105 hover:bg-pill-backgroundHover ssm:text-sm">
                <Icon className="text-lg" icon={Icons.FEEDBACK} />
                {t("navigation.menu.feedback")}
              </Link>
            </div>
            <div className="relative pointer-events-auto">
              <LinksDropdown>{loggedIn ? <UserAvatar withName /> : <NoUserAvatar />}</LinksDropdown>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
