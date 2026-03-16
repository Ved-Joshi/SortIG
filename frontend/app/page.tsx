"use client";

import { useQuery } from "@tanstack/react-query";

import { BacklogCardGrid } from "@/components/backlog-card-grid";
import { PipelineActionBar } from "@/components/pipeline-action-bar";
import { WorkerCard } from "@/components/worker-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getOverview } from "@/lib/api";
import { useUIStore } from "@/store/use-ui-store";

export default function DashboardPage() {
  const { data, error } = useQuery({
    queryKey: ["overview"],
    queryFn: getOverview,
    refetchInterval: 10000,
  });
  const eventFeed = useUIStore((state) => state.eventFeed);
  const events = eventFeed.length > 0 ? eventFeed : data?.events ?? [];

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <div className="text-xs uppercase tracking-[0.24em] text-muted-foreground">Operational Dashboard</div>
        <h1 className="text-4xl font-semibold tracking-tight">Pipeline control for your saved Instagram library</h1>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          Scrape, summarize, embed, and classify without losing visibility into background work. This dashboard is the control plane for the local SortIG pipeline.
        </p>
      </header>

      {error ? (
        <Alert className="border-destructive/20 bg-red-50">
          <AlertTitle>Backend unavailable</AlertTitle>
          <AlertDescription>{String(error)}</AlertDescription>
        </Alert>
      ) : null}

      <PipelineActionBar />

      {data ? <BacklogCardGrid backlog={data.backlog} /> : null}

      <div className="grid gap-4 xl:grid-cols-[1fr_1fr_1.2fr]">
        {data ? <WorkerCard title="Summarize All" worker={data.summarizeWorker} /> : null}
        {data ? <WorkerCard title="Embed All Summaries" worker={data.embedWorker} /> : null}
        <Card>
          <CardHeader>
            <CardTitle>Recent Activity</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {events.length === 0 ? (
              <div className="text-sm text-muted-foreground">No events yet.</div>
            ) : (
              events.map((event) => (
                <div key={event.id} className="rounded-xl border border-border bg-background/70 p-3">
                  <div className="text-xs uppercase tracking-[0.16em] text-muted-foreground">{event.kind}</div>
                  <div className="mt-2 text-sm">{event.message}</div>
                  <div className="mt-1 text-xs text-muted-foreground">{event.timestamp}</div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
