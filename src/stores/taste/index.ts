import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface TasteRatingEntry {
  stars: number; // 1..5
  title: string;
  year?: number;
  poster?: string;
  type: "movie" | "show";
  updatedAt: number;
}

export interface TasteStore {
  ratings: Record<string, TasteRatingEntry>;
  setRating(key: string, stars: number, entry: Omit<TasteRatingEntry, "stars" | "updatedAt">): void;
  removeRating(key: string): void;
  clear(): void;
}

export const tasteKeyFor = (type: "movie" | "show", tmdbId: string) => `${type}:${tmdbId}`;

export const useTasteStore = create(
  persist<TasteStore>(
    (set) => ({
      ratings: {},
      setRating(key, stars, entry) {
        set((state) => ({
          ratings: {
            ...state.ratings,
            [key]: {
              ...entry,
              stars,
              updatedAt: Date.now(),
            },
          },
        }));
      },
      removeRating(key) {
        set((state) => {
          const next = { ...state.ratings };
          delete next[key];
          return { ratings: next };
        });
      },
      clear() {
        set({ ratings: {} });
      },
    }),
    {
      name: "__MW::taste",
    },
  ),
);
