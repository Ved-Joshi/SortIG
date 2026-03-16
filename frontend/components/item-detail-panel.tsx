"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { MediaPreview } from "@/components/media-preview";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { runAction } from "@/lib/api";
import { SavedItem } from "@/lib/types";

export function ItemDetailPanel({ item }: { item?: SavedItem | null }) {
  const queryClient = useQueryClient();
  const retryMutation = useMutation({
    mutationFn: async () => runAction(`/api/items/${item?.id}/retry-summary`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["items"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
  });

  if (!item) {
    return (
      <Card className="sticky top-6">
        <CardContent className="p-8 text-sm text-muted-foreground">Select an item to inspect its summary, media, and metadata.</CardContent>
      </Card>
    );
  }

  const takeaways = extractTakeaways(item);

  return (
    <div className="sticky top-6 min-w-0 space-y-4">
      <MediaPreview previewUrl={item.previewUrl} mediaType={item.mediaType} title={item.title || item.instagramShortcode} />
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="flex-row items-center justify-between gap-4">
          <div className="min-w-0">
            <CardTitle className="truncate">{item.title || item.instagramShortcode}</CardTitle>
            <div className="mt-1 text-sm text-muted-foreground">{item.instagramShortcode}</div>
          </div>
          <Button variant="outline" onClick={() => retryMutation.mutate()} disabled={retryMutation.isPending}>
            Retry Summary
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <StatusBadge status={item.summaryStatus} />
            <StatusBadge status={item.mediaDownloadStatus} />
            {item.approvedCategoryName ? <StatusBadge status={item.approvedCategoryName} /> : null}
          </div>
          <div className="rounded-2xl bg-secondary/40 p-4">
            <div className="text-xs uppercase tracking-[0.16em] text-muted-foreground">What This Reel Is About</div>
            <p className="mt-2 text-sm leading-6 text-foreground">{item.summaryText || "No summary is available yet."}</p>
          </div>
          {takeaways.length ? (
            <div className="space-y-3">
              <div className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Actionable Takeaways</div>
              <div className="grid gap-2">
                {takeaways.map((takeaway, index) => (
                  <div key={`${item.id}-takeaway-${index}`} className="rounded-xl border border-border bg-background/80 px-4 py-3 text-sm text-foreground">
                    {takeaway}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          <Separator />
          <div className="space-y-3 text-sm">
            <DetailRow label="Creator" value={`@${item.creatorHandle || "unknown"}`} />
            <DetailRow label="Strategy" value={item.summaryStrategy || "—"} />
            <DetailRow label="Attempts" value={String(item.summaryAttempts)} />
            <DetailRow label="Error" value={item.summaryError || "—"} />
            <DetailRow label="Hashtags" value={item.hashtags.join(" ") || "—"} />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-3">
      <div className="text-muted-foreground">{label}</div>
      <div>{value}</div>
    </div>
  );
}

function extractTakeaways(item: SavedItem) {
  const raw = item.summaryJson?.actionable_takeaways;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
}
