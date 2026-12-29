import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, Icons } from "@/components/Icon";
import { adsConfig } from "@/setup/ads";
import { formatRemaining, hasAdFreePass, useAdPassStore } from "@/stores/adPass";

import { AdFreePassModal } from "./AdFreePassModal";

// The choice visitors get: keep browsing with ads, or sit through a few
// rewarded ads to go ad-free for a day. Only shown when ads are configured.
export function AdFreeOffer({ className }: { className?: string }) {
  const { t } = useTranslation();
  const config = adsConfig();
  const expiresAt = useAdPassStore((s) => s.expiresAt);
  const views = useAdPassStore((s) => s.views);
  const [open, setOpen] = useState(false);

  if (!config.enabled) return null;

  const active = hasAdFreePass(expiresAt);
  const pass = config.pass;

  return (
    <>
      <div
        className={`flex flex-col gap-3 rounded-2xl border border-utils-divider bg-background-secondary px-4 py-3 sm:flex-row sm:items-center ${
          className ?? ""
        }`}>
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-buttons-purple/15 text-lg text-buttons-purple">
            <Icon icon={active ? Icons.CIRCLE_CHECK : Icons.STAR} />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white">
              {active ? t("ads.pass.active", { time: formatRemaining(expiresAt - Date.now()) }) : t("ads.pass.offerTitle")}
            </p>
            <p className="text-xs text-type-secondary">
              {active
                ? t("ads.pass.activeHint")
                : views > 0
                  ? t("ads.pass.progress", { done: views, views: pass.views })
                  : t("ads.pass.offerBody", { views: pass.views, hours: pass.hours })}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="tabbable shrink-0 rounded-lg border border-buttons-purple px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-buttons-purple/20 sm:text-sm">
          {active ? t("ads.pass.extend") : t("ads.pass.offerButton")}
        </button>
      </div>
      <AdFreePassModal open={open} onClose={() => setOpen(false)} />
    </>
  );
}
