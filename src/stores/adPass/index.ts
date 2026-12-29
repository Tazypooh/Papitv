import { create } from "zustand";
import { persist } from "zustand/middleware";

import { adsConfig } from "@/setup/ads";

// The "ad-free pass": visitors can choose to sit through a handful of rewarded
// ads to unlock a stretch of ad-free browsing. Completed views are remembered
// between sessions so a pass can be earned over a couple of visits.
export interface AdPassStore {
  /** Timestamp (ms) until which ads stay hidden. 0 when there is no pass. */
  expiresAt: number;
  /** Rewarded ads completed towards the next pass. */
  views: number;
  completeView(): void;
  clear(): void;
}

export const useAdPassStore = create(
  persist<AdPassStore>(
    (set) => ({
      expiresAt: 0,
      views: 0,
      completeView() {
        set((state) => {
          const pass = adsConfig().pass;
          const nextViews = state.views + 1;
          if (nextViews < pass.views) return { views: nextViews };
          // A new pass starts now, or stacks on top of the current one.
          const base = Math.max(Date.now(), state.expiresAt);
          return { views: 0, expiresAt: base + pass.hours * 60 * 60 * 1000 };
        });
      },
      clear() {
        set({ expiresAt: 0, views: 0 });
      },
    }),
    { name: "__MW::adpass" },
  ),
);

/** True while the visitor has earned an active ad-free pass. */
export function hasAdFreePass(expiresAt: number): boolean {
  return expiresAt > Date.now();
}

export function formatRemaining(ms: number): string {
  const totalMinutes = Math.max(0, Math.ceil(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h`;
  return `${minutes}m`;
}
