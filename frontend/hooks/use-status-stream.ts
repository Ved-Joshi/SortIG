"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { getApiBase } from "@/lib/api";
import { useUIStore } from "@/store/use-ui-store";

export function useStatusStream() {
  const queryClient = useQueryClient();
  const pushEvents = useUIStore((state) => state.pushEvents);

  useEffect(() => {
    const eventSource = new EventSource(`${getApiBase()}/api/status/events`);

    eventSource.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        pushEvents([payload]);
        queryClient.invalidateQueries({ queryKey: ["overview"] });
        queryClient.invalidateQueries({ queryKey: ["items"] });
        queryClient.invalidateQueries({ queryKey: ["categories"] });
      } catch {
        // Ignore malformed SSE payloads.
      }
    };

    eventSource.onerror = () => {
      eventSource.close();
    };

    return () => {
      eventSource.close();
    };
  }, [pushEvents, queryClient]);
}
