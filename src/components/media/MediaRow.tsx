import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, Icons } from "@/components/Icon";
import { SectionHeading } from "@/components/layout/SectionHeading";
import { MediaItem } from "@/utils/mediaTypes";

import { WatchedMediaCard } from "./WatchedMediaCard";

export interface MediaRowItem {
  media: MediaItem;
  matchPct?: number;
}

export interface MediaRowProps {
  title: string;
  icon?: Icons;
  items: MediaRowItem[];
  ranked?: boolean;
  subtitle?: ReactNode;
  action?: ReactNode;
  closable?: boolean;
  onClose?: (media: MediaItem) => void;
}

const ARROW_CLASS =
  "tabbable flex h-8 w-8 items-center justify-center rounded-full border border-utils-divider bg-background-secondary text-type-secondary transition-colors hover:border-type-secondary hover:text-white disabled:cursor-default disabled:opacity-30 disabled:hover:border-utils-divider disabled:hover:text-type-secondary";

// A horizontal shelf of posters that scrolls sideways (swipe on phones, arrows
// on desktop) instead of pushing the page down like a grid does.
export function MediaRow(props: MediaRowProps) {
  const { t } = useTranslation();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(false);

  const updateEdges = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    setAtStart(el.scrollLeft <= 4);
    setAtEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateEdges();
    const el = scrollerRef.current;
    if (!el) return undefined;
    el.addEventListener("scroll", updateEdges, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(updateEdges);
      observer.observe(el);
    } else {
      window.addEventListener("resize", updateEdges);
    }
    return () => {
      el.removeEventListener("scroll", updateEdges);
      observer?.disconnect();
      window.removeEventListener("resize", updateEdges);
    };
  }, [updateEdges, props.items.length]);

  if (props.items.length === 0) return null;

  const scrollByPage = (direction: 1 | -1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.max(220, el.clientWidth * 0.85), behavior: "smooth" });
  };

  return (
    <div>
      <SectionHeading title={props.title} icon={props.icon}>
        {props.action ? <div className="mr-2 flex items-center">{props.action}</div> : null}
        {atStart && atEnd ? null : (
          <div className="hidden items-center gap-1.5 sm:flex">
            <button
              type="button"
              aria-label={t("home.rows.scrollLeft")}
              className={ARROW_CLASS}
              disabled={atStart}
              onClick={() => scrollByPage(-1)}>
              <Icon icon={Icons.CHEVRON_LEFT} />
            </button>
            <button
              type="button"
              aria-label={t("home.rows.scrollRight")}
              className={ARROW_CLASS}
              disabled={atEnd}
              onClick={() => scrollByPage(1)}>
              <Icon icon={Icons.CHEVRON_RIGHT} />
            </button>
          </div>
        )}
      </SectionHeading>
      {props.subtitle ? <div className="-mt-2 mb-4 text-sm text-type-secondary">{props.subtitle}</div> : null}
      <div ref={scrollerRef} className="media-row">
        {props.items.map((item, index) => (
          <div key={`${item.media.type}:${item.media.id}`} className="media-row-item">
            {props.ranked ? (
              <span className="media-row-rank" aria-hidden="true">
                {index + 1}
              </span>
            ) : null}
            <div className={props.ranked ? "w-[112px] sm:w-[148px] md:w-[160px]" : "w-[128px] sm:w-[156px] md:w-[168px]"}>
              <WatchedMediaCard
                media={item.media}
                matchPct={item.matchPct}
                closable={props.closable}
                onClose={props.onClose ? () => props.onClose?.(item.media) : undefined}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
