import merge from "lodash.merge";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { immer } from "zustand/middleware/immer";

import { isEnglishLanguage } from "@/utils/language";

export interface SubtitleStyling {
  /**
   * Text color of subtitles, hex string
   */
  color: string;

  /**
   * size percentage, ranges between 0.01 and 2
   */
  size: number;

  /**
   * background opacity, ranges between 0 and 1
   */
  backgroundOpacity: number;

  /**
   * background blur, ranges between 0 and 1
   */
  backgroundBlur: number;
}

export interface SubtitleStore {
  lastSync: {
    lastSelectedLanguage: string | null;
  };
  enabled: boolean;
  lastSelectedLanguage: string | null;
  styling: SubtitleStyling;
  overrideCasing: boolean;
  delay: number;
  updateStyling(newStyling: Partial<SubtitleStyling>): void;
  setLanguage(language: string | null): void;
  setCustomSubs(): void;
  setOverrideCasing(enabled: boolean): void;
  setDelay(delay: number): void;
  importSubtitleLanguage(lang: string | null): void;
  resetSubtitleSpecificSettings(): void;
}

export const useSubtitleStore = create(
  persist(
    immer<SubtitleStore>((set) => ({
      enabled: true,
      lastSync: {
        lastSelectedLanguage: "en",
      },
      lastSelectedLanguage: "en",
      overrideCasing: false,
      delay: 0,
      styling: {
        color: "#ffffff",
        backgroundOpacity: 0.5,
        size: 1,
        backgroundBlur: 0.5,
      },
      resetSubtitleSpecificSettings() {
        set((s) => {
          s.delay = 0;
          s.overrideCasing = false;
        });
      },
      updateStyling(newStyling) {
        set((s) => {
          if (newStyling.backgroundOpacity !== undefined) s.styling.backgroundOpacity = Math.min(1, Math.max(0, newStyling.backgroundOpacity));
          if (newStyling.backgroundBlur !== undefined) s.styling.backgroundBlur = Math.min(1, Math.max(0, newStyling.backgroundBlur));
          if (newStyling.color !== undefined) s.styling.color = newStyling.color.toLowerCase();
          if (newStyling.size !== undefined) s.styling.size = Math.min(10, Math.max(0.01, newStyling.size));
        });
      },
      setLanguage(lang) {
        if (lang && !isEnglishLanguage(lang)) return;
        set((s) => {
          s.enabled = !!lang;
          if (lang) s.lastSelectedLanguage = "en";
        });
      },
      setCustomSubs() {
        set((s) => {
          s.enabled = true;
          s.lastSelectedLanguage = null;
        });
      },
      setOverrideCasing(enabled) {
        set((s) => {
          s.overrideCasing = enabled;
        });
      },
      setDelay(delay) {
        set((s) => {
          s.delay = Math.max(Math.min(3600, delay), -3600);
        });
      },
      importSubtitleLanguage(lang) {
        const englishLanguage = lang && isEnglishLanguage(lang) ? "en" : null;
        set((s) => {
          s.lastSelectedLanguage = englishLanguage;
          s.lastSync.lastSelectedLanguage = englishLanguage;
        });
      },
    })),
    {
      name: "__MW::subtitles",
      version: 3,
      migrate: (persistedState) => {
        if (!persistedState || typeof persistedState !== "object") {
          return persistedState as SubtitleStore;
        }
        const state = { ...(persistedState as Record<string, unknown>) };
        // Automatic subtitle delay was removed; keep only the settings that
        // still exist and start the manual delay from a clean value.
        delete state.autoDelay;
        delete state.autoDelayLast;
        delete state.autoDelayStatus;
        delete state.delayManualAt;
        state.delay = 0;
        return state as unknown as SubtitleStore;
      },
      merge: (persisted, current) => {
        const merged = merge({}, current, persisted);
        merged.enabled = true;
        merged.lastSelectedLanguage = "en";
        merged.lastSync.lastSelectedLanguage = "en";
        return merged;
      },
    },
  ),
);
