"use client";

import { useUIStore } from "@/store/use-ui-store";
import { Category } from "@/lib/types";
import { StatusBadge } from "@/components/status-badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function CategoryTable({ categories }: { categories: Category[] }) {
  const selectedCategoryId = useUIStore((state) => state.selectedCategoryId);
  const setSelectedCategoryId = useUIStore((state) => state.setSelectedCategoryId);

  return (
    <ScrollArea className="rounded-2xl border border-border bg-card shadow-panel">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Description</TableHead>
            <TableHead>Candidates</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {categories.map((category) => (
            <TableRow
              key={category.id}
              className={selectedCategoryId === category.id ? "bg-secondary" : ""}
              onClick={() => setSelectedCategoryId(category.id)}
            >
              <TableCell className="font-medium">{category.name}</TableCell>
              <TableCell><StatusBadge status={category.status} /></TableCell>
              <TableCell>{category.description || "—"}</TableCell>
              <TableCell>{category.candidateCount}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </ScrollArea>
  );
}
