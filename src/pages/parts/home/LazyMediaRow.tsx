import { useEffect, useRef, useState } from "react";

import { RecommendationItem } from "@/backend/recommendation/types";
import { Icons } from "@/components/Icon";
import { SectionHeading } from "@/components/layout/SectionHeading";
import { MediaRow } from "@/components/media/MediaRow";

export interface LazyMediaRowProps {
  title: string;
  icon?: Icons;
  ranked?: boolean;
  load: () => Promise<RecommendationItem[]>;
}

// Only asks TMDB for a shelf's titles once the shelf is about to scroll into
// view, so the home page does not fire a dozen requests on load. Rows that
// have nothing to show disappear without leaving a gap.
export function LazyMediaRow(props: LazyMediaRowProps) {
  const { title, icon, ranked, load } = props;
  const holderRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [items, setItems] = useState<RecommendationItem[] | null>(null);

  useEffect(() => {
    if (visible) return undefined;
    const holder = holderRef.current;
    if (!holder) return undefined;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(holder);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return undefined;
    let cancelled = false;
    load()
      .then((next) => {
        if (!cancelled) setItems(next);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, load]);

  if (items && items.length === 0) return null;

  return (
    <div ref={holderRef}>
      {items ? <MediaRow title={title} icon={icon} ranked={ranked} items={items} /> : <RowSkeleton title={title} icon={icon} ranked={ranked} />}
    </div>
  );
}

function RowSkeleton(props: { title: string; icon?: Icons; ranked?: boolean }) {
  return (
    <div>
      <SectionHeading title={props.title} icon={props.icon} />
      <div className="media-row">
        {Array.from({ length: 7 }).map((_, index) => (
          <div key={index} className="media-row-item">
            {props.ranked ? <span className="media-row-rank media-row-rank-placeholder">{index + 1}</span> : null}
            <div className={props.ranked ? "w-[112px] shrink-0 sm:w-[148px] md:w-[160px]" : "w-[128px] shrink-0 sm:w-[156px] md:w-[168px]"}>
              <div className="mb-4 aspect-[2/3] w-full animate-pulse rounded-xl bg-background-secondary" />
              <div className="mb-2 h-4 w-3/4 animate-pulse rounded bg-background-secondary" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-background-secondary" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
