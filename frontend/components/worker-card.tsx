"use client";

import { LoaderCircle } from "lucide-react";

import { StatusBadge } from "@/components/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { WorkerStatus } from "@/lib/types";

export function WorkerCard({ title, worker }: { title: string; worker: WorkerStatus }) {
  return (
    <Card className="min-h-[188px]">
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle>{title}</CardTitle>
          <div className="flex items-center gap-2">
            {worker.state === "running" ? <LoaderCircle className="h-4 w-4 animate-spin text-primary" /> : null}
            <StatusBadge status={worker.state} />
          </div>
        </div>
        <CardDescription>{worker.lastMessage}</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-3 text-sm">
        <Metric label="Batches" value={worker.processedBatches} />
        <Metric label="Items" value={worker.processedItems} />
        <Metric label="Started" value={worker.lastRunStartedAt ? "Yes" : "No"} />
        <Metric label="Completed" value={worker.lastRunCompletedAt ? "Yes" : "No"} />
      </CardContent>
    </Card>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-border bg-background/70 p-3">
      <div className="text-xs uppercase tracking-[0.16em] text-muted-foreground">{label}</div>
      <div className="mt-2 text-lg font-semibold">{value}</div>
    </div>
  );
}
