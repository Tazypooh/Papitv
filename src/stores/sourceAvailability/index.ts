import { create } from "zustand";

export type SourceCheckStatus = "success" | "notfound" | "failure" | "pending" | "waiting";

export interface SourceAvailabilityStore {
  statuses: Record<string, SourceCheckStatus>;
  setStatus: (id: string, status: SourceCheckStatus) => void;
  reset: () => void;
}

/**
 * Last scrape result per source id, so the player menus can mark which
 * sources actually returned a stream for the title on screen.
 */
export const useSourceAvailability = create<SourceAvailabilityStore>((set) => ({
  statuses: {},
  setStatus(id, status) {
    set((state) => (state.statuses[id] === status ? state : { statuses: { ...state.statuses, [id]: status } }));
  },
  reset() {
    set({ statuses: {} });
  },
}));
