import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { BacklogStatus } from "@/lib/types";

const stats: Array<{ key: keyof BacklogStatus; label: string }> = [
  { key: "totalItems", label: "Total Items" },
  { key: "pendingMedia", label: "Pending Media" },
  { key: "pendingSummaries", label: "Pending Summaries" },
  { key: "readySummaries", label: "Ready Summaries" },
  { key: "failedSummaries", label: "Failed Summaries" },
  { key: "pendingSummaryEmbeddings", label: "Pending Embeddings" },
];

export function BacklogCardGrid({ backlog }: { backlog: BacklogStatus }) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {stats.map((stat) => (
        <Card key={stat.key}>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-muted-foreground">{stat.label}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-semibold tracking-tight">{backlog[stat.key]}</div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
