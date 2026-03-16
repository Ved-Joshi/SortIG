"use client";

import { useUIStore } from "@/store/use-ui-store";
import { SavedItem } from "@/lib/types";
import { StatusBadge } from "@/components/status-badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function ItemTable({ items }: { items: SavedItem[] }) {
  const selectedItemId = useUIStore((state) => state.selectedItemId);
  const setSelectedItemId = useUIStore((state) => state.setSelectedItemId);

  return (
    <ScrollArea className="rounded-2xl border border-border bg-card shadow-panel">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Shortcode</TableHead>
            <TableHead>Title</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Creator</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Strategy</TableHead>
            <TableHead>Attempts</TableHead>
            <TableHead>Category</TableHead>
            <TableHead>Media</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow
              key={item.id}
              className={selectedItemId === item.id ? "bg-secondary" : ""}
              onClick={() => setSelectedItemId(item.id)}
            >
              <TableCell className="font-medium">{item.instagramShortcode}</TableCell>
              <TableCell className="max-w-[320px]">
                <div className="line-clamp-2 text-sm text-foreground">{item.title || item.summaryText || "—"}</div>
              </TableCell>
              <TableCell>{item.mediaType}</TableCell>
              <TableCell>@{item.creatorHandle || "unknown"}</TableCell>
              <TableCell><StatusBadge status={item.summaryStatus} /></TableCell>
              <TableCell>{item.summaryStrategy || "—"}</TableCell>
              <TableCell>{item.summaryAttempts}</TableCell>
              <TableCell>{item.approvedCategoryName || "—"}</TableCell>
              <TableCell><StatusBadge status={item.mediaDownloadStatus} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </ScrollArea>
  );
}
