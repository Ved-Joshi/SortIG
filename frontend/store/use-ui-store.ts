"use client";

import { create } from "zustand";

type UIState = {
  selectedItemId: string | null;
  selectedCategoryId: string | null;
  eventFeed: Array<{ id: number; message: string; kind: string; timestamp: string }>;
  setSelectedItemId: (id: string | null) => void;
  setSelectedCategoryId: (id: string | null) => void;
  pushEvents: (events: Array<{ id: number; message: string; kind: string; timestamp: string }>) => void;
};

export const useUIStore = create<UIState>((set) => ({
  selectedItemId: null,
  selectedCategoryId: null,
  eventFeed: [],
  setSelectedItemId: (selectedItemId) => set({ selectedItemId }),
  setSelectedCategoryId: (selectedCategoryId) => set({ selectedCategoryId }),
  pushEvents: (events) =>
    set((state) => {
      const seen = new Set(state.eventFeed.map((event) => event.id));
      const merged = [...state.eventFeed];
      for (const event of events) {
        if (!seen.has(event.id)) {
          merged.unshift(event);
        }
      }
      return { eventFeed: merged.slice(0, 25) };
    }),
}));
