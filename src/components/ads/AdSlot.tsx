import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, Icons } from "@/components/Icon";
import { AdSlotName, AdSponsor, slotConfig } from "@/setup/ads";
import { hasAdFreePass, useAdPassStore } from "@/stores/adPass";

const DEFAULT_FRAME_HEIGHT = 90;

function SponsorCard({ sponsor }: { sponsor: AdSponsor }) {
  const { t } = useTranslation();
  return (
    <a
      href={sponsor.href}
      target="_blank"
      rel="sponsored noopener noreferrer"
      className="tabbable group flex items-center gap-4 rounded-2xl border border-utils-divider bg-background-secondary px-4 py-3 transition-colors hover:border-buttons-purple/60">
      {sponsor.image ? (
        <img src={sponsor.image} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded-xl object-cover sm:h-16 sm:w-16" />
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block text-[10px] font-bold uppercase tracking-wide text-type-secondary">{sponsor.brand ?? t("ads.sponsored")}</span>
        <span className="block truncate text-base font-bold text-white">{sponsor.title}</span>
        {sponsor.subtitle ? <span className="line-clamp-2 block text-sm text-type-secondary">{sponsor.subtitle}</span> : null}
      </span>
      <Icon
        icon={Icons.CHEVRON_RIGHT}
        className="text-lg text-type-secondary transition-transform duration-100 group-hover:translate-x-0.5 group-hover:text-white"
      />
    </a>
  );
}

export function AdFrame({ html, height }: { html: string; height: number }) {
  // The network's snippet runs in its own document so its scripts cannot slow
  // down or rewrite the app page (many networks use document.write).
  const doc = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}body{display:flex;align-items:center;justify-content:center}iframe{border:0;max-width:100%}</style></head><body>${html}</body></html>`;
  return (
    <iframe
      title="Advertisement"
      sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={doc}
      loading="lazy"
      className="block w-full border-0"
      style={{ height }}
    />
  );
}

export function AdSlot({ name, className }: { name: AdSlotName; className?: string }) {
  const { t } = useTranslation();
  const slot = slotConfig(name);
  const expiresAt = useAdPassStore((s) => s.expiresAt);
  const rootRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const hasSlot = Boolean(slot);

  // Only start loading the ad when it is about to scroll into view, so it never
  // holds up the page or eats data the visitor does not see.
  useEffect(() => {
    if (!hasSlot) return undefined;
    const el = rootRef.current;
    if (!el) return undefined;
    if (typeof IntersectionObserver === "undefined") {
      setShown(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShown(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasSlot]);

  if (!slot) return null;
  if (hasAdFreePass(expiresAt)) return null;

  const height = slot.height ?? DEFAULT_FRAME_HEIGHT;

  return (
    <div ref={rootRef} className={className}>
      {slot.sponsor ? (
        <SponsorCard sponsor={slot.sponsor} />
      ) : (
        <>
          {shown && slot.html ? <AdFrame html={slot.html} height={height} /> : <div style={{ height }} aria-hidden="true" />}
          <p className="mt-1 text-center text-[10px] font-semibold uppercase tracking-wide text-type-secondary opacity-70">
            {t("ads.advertisement")}
          </p>
        </>
      )}
    </div>
  );
}
