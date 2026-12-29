import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { RecommendationItem } from "@/backend/recommendation/types";
import { Icon, Icons } from "@/components/Icon";
import { SectionHeading } from "@/components/layout/SectionHeading";

import { WatchedMediaCard } from "./WatchedMediaCard";

export interface MediaRowProps {
  title: string;
  icon?: Icons;
  items: RecommendationItem[];
  ranked?: boolean;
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
      <div ref={scrollerRef} className="media-row">
        {props.items.map((item, index) => (
          <div key={`${item.media.type}:${item.media.id}`} className="media-row-item">
            {props.ranked ? (
              <span className="media-row-rank" aria-hidden="true">
                {index + 1}
              </span>
            ) : null}
            <div className={props.ranked ? "w-[112px] sm:w-[148px] md:w-[160px]" : "w-[128px] sm:w-[156px] md:w-[168px]"}>
              <WatchedMediaCard media={item.media} matchPct={item.matchPct} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
