import { Badge } from "@/components/ui/badge";

type StatusBadgeProps = {
  status: string | null | undefined;
};

export function StatusBadge({ status }: StatusBadgeProps) {
  const normalized = (status || "").toLowerCase();
  if (["ready", "approved", "downloaded"].includes(normalized)) {
    return <Badge variant="success">{status}</Badge>;
  }
  if (["failed", "rejected", "impossible"].includes(normalized)) {
    return <Badge variant="destructive">{status}</Badge>;
  }
  if (["running", "pending", "needs_retry", "proposed"].includes(normalized)) {
    return <Badge variant="warning">{status}</Badge>;
  }
  return <Badge variant="outline">{status || "unknown"}</Badge>;
}
