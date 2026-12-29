import { useCallback, useState } from "react";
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

import { BrandPill } from "./BrandPill";

export interface NavigationProps {
  bg?: boolean;
  noLightbar?: boolean;
  doBackground?: boolean;
}

export function Navigation(props: NavigationProps) {
  const bannerHeight = useBannerSize();
  const { loggedIn } = useAuth();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [picking, setPicking] = useState(false);

  // The dice button: look up a random movie or show and open its page.
  const pickRandom = useCallback(async () => {
    if (picking) return;
    setPicking(true);
    try {
      const media = await loadRandomTitle();
      if (media) navigate(`/title/${encodeURIComponent(mediaItemToId(media))}`);
    } catch {
      // Stay where the viewer is when the lookup fails.
    } finally {
      setPicking(false);
    }
  }, [navigate, picking]);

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
                disabled={picking}
                title={t("navigation.menu.random")}
                aria-label={t("navigation.menu.random")}
                className="tabbable flex items-center gap-1.5 rounded-full bg-pill-background bg-opacity-50 px-3 py-2 text-xs font-bold text-white backdrop-blur-lg transition-[background,transform] duration-100 hover:scale-105 hover:bg-pill-backgroundHover disabled:opacity-60 ssm:text-sm">
                <Icon className={`text-lg ${picking ? "animate-spin" : ""}`} icon={Icons.DICE} />
                <span className="hidden ssm:inline">{t("navigation.menu.random")}</span>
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
