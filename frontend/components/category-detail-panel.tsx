"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { MediaPreview } from "@/components/media-preview";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { StatusBadge } from "@/components/status-badge";
import { runAction } from "@/lib/api";
import { Category, SavedItem } from "@/lib/types";

export function CategoryDetailPanel({
  category,
  categoryItems,
  categories,
}: {
  category?: Category | null;
  categoryItems: SavedItem[];
  categories: Category[];
}) {
  const queryClient = useQueryClient();
  const [renameValue, setRenameValue] = useState("");
  const [mergeTarget, setMergeTarget] = useState("");
  const [selectedCategoryItemId, setSelectedCategoryItemId] = useState<string | null>(null);

  useEffect(() => {
    if (!categoryItems.length) {
      setSelectedCategoryItemId(null);
      return;
    }
    if (!selectedCategoryItemId || !categoryItems.some((item) => item.id === selectedCategoryItemId)) {
      setSelectedCategoryItemId(categoryItems[0].id);
    }
  }, [category?.id, categoryItems, selectedCategoryItemId]);

  const mutation = useMutation({
    mutationFn: async (config: { path: string; body?: Record<string, unknown> }) => runAction(config.path, config.body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["categories"] });
      queryClient.invalidateQueries({ queryKey: ["items"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
  });

  const selectedCategoryItem = categoryItems.find((item) => item.id === selectedCategoryItemId) ?? categoryItems[0] ?? null;
  const takeaways = selectedCategoryItem ? extractTakeaways(selectedCategoryItem) : [];

  if (!category) {
    return (
      <Card className="sticky top-6">
        <CardContent className="p-8 text-sm text-muted-foreground">Select a category to inspect and manage it.</CardContent>
      </Card>
    );
  }

  return (
    <Card className="sticky top-6 min-w-0 overflow-hidden">
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle>{category.name}</CardTitle>
          <StatusBadge status={category.status} />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{category.description || "No description available."}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => mutation.mutate({ path: `/api/categories/${category.id}/approve` })}>Approve</Button>
          <Button variant="outline" onClick={() => mutation.mutate({ path: `/api/categories/${category.id}/reject` })}>Reject</Button>
        </div>
        <Separator />
        <div className="space-y-2">
          <div className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Rename</div>
          <div className="flex gap-2">
            <Input placeholder={category.name} value={renameValue} onChange={(event) => setRenameValue(event.target.value)} />
            <Button
              variant="outline"
              onClick={() => mutation.mutate({ path: `/api/categories/${category.id}/rename`, body: { name: renameValue } })}
              disabled={!renameValue.trim()}
            >
              Rename
            </Button>
          </div>
        </div>
        <div className="space-y-2">
          <div className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Merge Into</div>
          <div className="flex gap-2">
            <Select value={mergeTarget} onChange={(event) => setMergeTarget(event.target.value)}>
              <option value="">Select target category</option>
              {categories.filter((entry) => entry.id !== category.id).map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </Select>
            <Button
              variant="outline"
              onClick={() =>
                mutation.mutate({
                  path: "/api/categories/merge",
                  body: { sourceCategoryId: category.id, targetCategoryId: mergeTarget },
                })
              }
              disabled={!mergeTarget}
            >
              Merge
            </Button>
          </div>
        </div>
        <Separator />
        <div className="space-y-3">
          <div className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Category Reels</div>
          <div className="grid min-w-0 gap-4 xl:grid-cols-[0.95fr_1.05fr]">
            <ScrollArea className="h-[520px] rounded-2xl border border-border bg-background/70">
              <div className="space-y-3 p-3">
                {categoryItems.map((item) => (
                  <button
                    key={item.id}
                    className="w-full rounded-xl border border-border bg-card/80 p-3 text-left transition-colors hover:bg-secondary/60 data-[active=true]:bg-secondary"
                    data-active={selectedCategoryItem?.id === item.id}
                    onClick={() => setSelectedCategoryItemId(item.id)}
                    type="button"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate font-medium">{item.title || item.instagramShortcode}</div>
                        <div className="mt-1 text-xs text-muted-foreground">{item.instagramShortcode}</div>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {typeof item.candidateScore === "number" ? item.candidateScore.toFixed(3) : "—"}
                      </div>
                    </div>
                    <div className="mt-2 line-clamp-3 text-sm text-muted-foreground">{item.summaryText || "No summary available."}</div>
                  </button>
                ))}
              </div>
            </ScrollArea>
            <div className="min-w-0 space-y-4">
              {selectedCategoryItem ? (
                <>
                  <MediaPreview
                    previewUrl={selectedCategoryItem.previewUrl}
                    mediaType={selectedCategoryItem.mediaType}
                    title={selectedCategoryItem.title || selectedCategoryItem.instagramShortcode}
                  />
                  <div className="rounded-2xl border border-border bg-background/70 p-4">
                    <div className="text-lg font-semibold">{selectedCategoryItem.title || selectedCategoryItem.instagramShortcode}</div>
                    <div className="mt-1 text-sm text-muted-foreground">{selectedCategoryItem.instagramShortcode}</div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <StatusBadge status={selectedCategoryItem.summaryStatus} />
                      <StatusBadge status={selectedCategoryItem.mediaDownloadStatus} />
                    </div>
                    <p className="mt-4 text-sm leading-6 text-foreground">{selectedCategoryItem.summaryText || "No summary available."}</p>
                    {takeaways.length ? (
                      <div className="mt-4 space-y-3">
                        <div className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Actionable Takeaways</div>
                        <div className="grid gap-2">
                          {takeaways.map((takeaway, index) => (
                            <div key={`${selectedCategoryItem.id}-takeaway-${index}`} className="rounded-xl border border-border bg-card/80 px-4 py-3 text-sm text-foreground">
                              {takeaway}
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </>
              ) : (
                <div className="rounded-2xl border border-dashed border-border p-6 text-sm text-muted-foreground">
                  No reels are currently assigned to this category.
                </div>
              )}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function extractTakeaways(item: SavedItem) {
  const raw = item.summaryJson?.actionable_takeaways;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
}
