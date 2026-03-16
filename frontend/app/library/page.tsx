"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { ItemDetailPanel } from "@/components/item-detail-panel";
import { ItemTable } from "@/components/item-table";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { getItem, getItems } from "@/lib/api";
import { useUIStore } from "@/store/use-ui-store";

export default function LibraryPage() {
  const [summaryStatus, setSummaryStatus] = useState("");
  const [mediaType, setMediaType] = useState("");
  const [search, setSearch] = useState("");
  const selectedItemId = useUIStore((state) => state.selectedItemId);

  const itemsQuery = useQuery({
    queryKey: ["items", summaryStatus, mediaType, search],
    queryFn: () => getItems({ summary_status: summaryStatus, media_type: mediaType, search, limit: 50 }),
    refetchInterval: 15000,
  });

  const itemQuery = useQuery({
    queryKey: ["items", selectedItemId, "detail"],
    queryFn: () => getItem(selectedItemId!),
    enabled: Boolean(selectedItemId),
  });

  const items = useMemo(() => itemsQuery.data?.items ?? [], [itemsQuery.data]);

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <div className="text-xs uppercase tracking-[0.24em] text-muted-foreground">Library</div>
        <h1 className="text-3xl font-semibold tracking-tight">Inspect saved items and their summary state</h1>
      </header>

      <div className="grid gap-3 md:grid-cols-[220px_220px_1fr]">
        <Select value={summaryStatus} onChange={(event) => setSummaryStatus(event.target.value)}>
          <option value="">All summary states</option>
          <option value="pending">Pending</option>
          <option value="running">Running</option>
          <option value="ready">Ready</option>
          <option value="needs_retry">Needs retry</option>
          <option value="failed">Failed</option>
        </Select>
        <Select value={mediaType} onChange={(event) => setMediaType(event.target.value)}>
          <option value="">All media types</option>
          <option value="reel">Reel</option>
          <option value="video">Video</option>
          <option value="image">Image</option>
          <option value="post">Post</option>
        </Select>
        <Input placeholder="Search summaries, captions, or shortcodes" value={search} onChange={(event) => setSearch(event.target.value)} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.25fr_0.95fr]">
        <ItemTable items={items} />
        <ItemDetailPanel item={itemQuery.data} />
      </div>
    </div>
  );
}
