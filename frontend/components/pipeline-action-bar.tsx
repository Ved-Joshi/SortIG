"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { runAction } from "@/lib/api";

const actionButtons = [
  { label: "Scrape Saved", path: "/api/actions/scrape", variant: "secondary" as const },
  { label: "Summarize All", path: "/api/actions/summarize-all/start", variant: "default" as const },
  { label: "Embed All Summaries", path: "/api/actions/embed-all/start", variant: "outline" as const },
  { label: "Run Full Pipeline", path: "/api/actions/pipeline/run", variant: "default" as const },
];

export function PipelineActionBar() {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (path: string) => runAction(path),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["overview"] });
      queryClient.invalidateQueries({ queryKey: ["items"] });
      queryClient.invalidateQueries({ queryKey: ["categories"] });
    },
  });

  return (
    <div className="flex flex-wrap gap-3">
      {actionButtons.map((action) => (
        <Button
          key={action.label}
          variant={action.variant}
          onClick={() => mutation.mutate(action.path)}
          disabled={mutation.isPending}
        >
          {action.label}
        </Button>
      ))}
    </div>
  );
}
