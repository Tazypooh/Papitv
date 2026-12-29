import { ReactNode, useEffect, useRef, useState } from "react";

export interface LazyMountProps {
  children: ReactNode;
  /** Start mounting this far before the section scrolls into view. */
  rootMargin?: string;
  className?: string;
}

// The game-engine trick for a web page: off-screen sections are not mounted at
// all until they are about to scroll into view, so they cost nothing to load
// (no requests, no images, no rows) until the visitor actually looks at them.
export function LazyMount({ children, rootMargin = "800px 0px", className }: LazyMountProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (visible) return undefined;
    const el = ref.current;
    if (!el) return undefined;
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
      { rootMargin },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible, rootMargin]);

  return (
    <div ref={ref} className={className}>
      {visible ? children : null}
    </div>
  );
}
